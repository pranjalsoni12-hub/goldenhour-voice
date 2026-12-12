import { alertFromState, shouldAutoAlertCall, type AlertInput } from '../logic/dispatchAlert';
import type { StoreHandle } from '../state/storeCore';
import type { GuideId } from '../types';
import { companionView, isMediaKind, whatsappText } from './companionView';
import { postOptional, probeOptional } from './optionalApi';

export const CALL_ENDPOINT = '/api/call/trigger';
export const WHATSAPP_ENDPOINT = '/api/whatsapp/send';

export interface CompanionApi {
  probe(): Promise<void>;
  callEnabled(): boolean;
  whatsappEnabled(): boolean;
  triggerCall(alert: AlertInput): Promise<boolean>;
  sendWhatsApp(text: string, guide?: GuideId): Promise<boolean>;
}

/** HTTP implementation over the optional Vercel functions (off in Docker / dev / tests). */
export class HttpCompanionApi implements CompanionApi {
  private call = false;
  private wa = false;
  private probing: Promise<void> | null = null;

  probe(): Promise<void> {
    this.probing ??= (async () => {
      const [call, wa] = await Promise.all([probeOptional(CALL_ENDPOINT), probeOptional(WHATSAPP_ENDPOINT)]);
      this.call = Boolean(call);
      this.wa = Boolean(wa);
    })();
    return this.probing;
  }
  callEnabled = () => this.call;
  whatsappEnabled = () => this.wa;
  async triggerCall(alert: AlertInput): Promise<boolean> {
    return (await postOptional(CALL_ENDPOINT, alert))?.ok === true;
  }
  async sendWhatsApp(text: string, guide?: GuideId): Promise<boolean> {
    return (await postOptional(WHATSAPP_ENDPOINT, { text, guide }))?.ok === true;
  }
}

/**
 * Live-call companion for one tab.
 *  - Auto alert call on the first critical trigger (not breathing, severe bleeding, ER
 *    pre-alert), once per case, from the tab that owns the bystander case. Twilio when
 *    configured; otherwise (or if Twilio fails) the in-app incoming-call simulation.
 *  - Manual "Start Live Call" from any tab.
 *  - Mirrors the sole-sender companion feed to a real WhatsApp chat, in order, when the
 *    Twilio WhatsApp sandbox is configured.
 */
export class CallCompanion {
  private mirrored = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private mirroredCase: string | null = null;

  constructor(
    private store: StoreHandle,
    private api: CompanionApi,
    private isOwner: () => boolean,
  ) {
    store.subscribe((a) => {
      if (a.type === 'RESET') return;
      this.onChange();
    });
  }

  probe(): Promise<void> {
    return this.api.probe();
  }

  /** "Start Live Call" button (EMT / ER / demo menu). */
  startLiveCall(): void {
    this.placeCall('manual');
  }

  private onChange() {
    if (!this.isOwner()) return;
    const s = this.store.getState();
    if (shouldAutoAlertCall(s)) this.placeCall('auto');
    // Basic phone (no WhatsApp): nothing to mirror; the call itself carries the coaching.
    if (this.api.whatsappEnabled() && s.whatsappAvailable !== false) this.mirror();
  }

  private placeCall(trigger: 'auto' | 'manual') {
    const s = this.store.getState();
    if (!s.started) return;
    const twilio = this.api.callEnabled();
    this.store.dispatch({ type: 'ALERT_CALL', mode: twilio ? 'twilio' : 'simulated', trigger });
    if (!twilio) return;
    void this.api.triggerCall(alertFromState(this.store.getState())).then((ok) => {
      // No signal / Twilio error: never a dead end - ring in-app instead.
      if (!ok && this.store.getState().caseId === s.caseId) {
        this.store.dispatch({ type: 'ALERT_CALL', mode: 'simulated', trigger: 'fallback' });
      }
    });
  }

  private mirror() {
    const s = this.store.getState();
    if (s.caseId !== this.mirroredCase) {
      this.mirroredCase = s.caseId;
      this.mirrored.clear();
    }
    // Media only (pin, photo, tracking link, a guide card when it appears) - the spoken lines of
    // the 108 call are never mirrored as chat text.
    for (const entry of companionView(s.messages)) {
      if (!isMediaKind(entry.message)) continue;
      const id = entry.message.id;
      if (this.mirrored.has(id)) continue;
      this.mirrored.add(id);
      const text = whatsappText(entry, this.store.getLocal().dialect);
      if (!text) continue;
      const guide = entry.message.kind === 'guide' ? entry.message.guide : undefined;
      this.queue = this.queue.then(() => this.api.sendWhatsApp(text, guide)).catch(() => false);
    }
  }
}
