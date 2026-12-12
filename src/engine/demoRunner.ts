import type { StoreHandle } from '../state/storeCore';
import type { DemoName } from '../types';
import { wait } from '../utils/misc';
import { whenIdle } from '../voice/tts';
import type { BystanderEngine } from './bystanderEngine';
import type { EmtEngine } from './emtEngine';

export const DEMO_SCENARIOS: ReadonlyArray<{ id: DemoName; label: string; description: string }> = [
  {
    id: 'bleeding_biker',
    label: 'Bleeding Biker',
    description: 'Bundelkhandi intake (ear bleed + leg bleed) → flags → first aid → ER pre-alert → EMT handoff (GCS 8, RED).',
  },
  {
    id: 'cpr_mode',
    label: 'CPR Mode',
    description: '“Saans nahi chal rahi” → not_breathing → 110 BPM CPR coach.',
  },
  {
    id: 'noisy_highway',
    label: 'Noisy Highway',
    description: 'Silence + low-confidence speech → noise fallback with HAAN / NA buttons.',
  },
];

/**
 * Scripted, no-mic scenarios. They feed text through the SAME engine entry
 * points as live speech, so the demo exercises the real logic.
 */
export class DemoRunner {
  private token = 0;
  private store: StoreHandle;
  private bystander: BystanderEngine;
  private emt: EmtEngine;

  constructor(store: StoreHandle, bystander: BystanderEngine, emt: EmtEngine) {
    this.store = store;
    this.bystander = bystander;
    this.emt = emt;
  }

  stop(): void {
    this.token += 1;
    if (this.store.getLocal().demo) this.store.setLocal({ demo: null });
  }

  /** `keepView`: don't switch views (e.g. this tab is pinned to the ER screen via ?view=er). */
  async run(name: DemoName, opts: { keepView?: boolean } = {}): Promise<void> {
    const token = ++this.token;
    const alive = () => this.token === token;
    /** Wait for the bot to finish talking, then a short beat. Returns false if cancelled. */
    const beat = async (ms: number) => {
      await whenIdle(15_000);
      await wait(ms);
      return alive();
    };

    this.store.setLocal(opts.keepView ? { demo: name } : { demo: name, view: 'bystander' });
    this.bystander.setMic(false);
    this.emt.setMic(false);

    try {
      await this.bystander.start({ demo: true });
      if (!alive()) return;
      if (name === 'bleeding_biker') await this.bleedingBiker(beat, Boolean(opts.keepView));
      else if (name === 'cpr_mode') await this.cprMode(beat);
      else await this.noisyHighway(beat);
    } finally {
      if (alive()) {
        this.store.setLocal({ demo: null });
        // Scripted part done: the EMT dashboard on screen goes back to hands-free listening.
        if (this.emt.owned) this.emt.enterView();
      }
    }
  }

  private async bleedingBiker(beat: (ms: number) => Promise<boolean>, keepView: boolean) {
    if (!(await beat(500))) return;
    this.bystander.handleUtterance(
      'Main Rahul bol raha hoon, Silk Board ke paas accident hua hai, biker behosh hai, helmet pehna hai, kaan se khoon aa raha hai, aur mora ke lohu beh rao hai.',
      0.92,
    );

    if (!(await beat(300))) return;
    await this.bystander.handlePhoto(null);

    for (let i = 0; i < 8; i++) {
      const s = this.store.getState();
      if (s.phase !== 'steps' || s.steps[s.stepIndex]?.id === 'breathing_check') break;
      if (!(await beat(900))) return;
      this.bystander.handleUtterance('Ho gaya', 0.9);
    }

    if (!(await beat(1200))) return;
    this.bystander.handleUtterance('Haan, saans chal rahi hai', 0.9);

    if (!(await beat(1500))) return;
    if (!keepView) this.store.setLocal({ view: 'emt' });

    if (!(await beat(900))) return;
    this.emt.markArrived();

    if (!(await beat(900))) return;
    this.emt.handleUtterance(
      'Collar on, SpO2 nabbe, BP 95 by 60, RR 28, eyes open to pain, incomprehensible sounds, withdraws from pain.',
      0.9,
    );

    if (!(await beat(900))) return;
    this.emt.handleUtterance('Confirm', 0.95);
  }

  private async cprMode(beat: (ms: number) => Promise<boolean>) {
    if (!(await beat(500))) return;
    this.bystander.handleUtterance('Main Amit bol raha hoon, Electronic City toll ke paas ek aadmi gir gaya hai, saans nahi chal rahi, mujhe CPR nahi aata!', 0.9);
    // CPR coaching now loops until "Saans aa gayi", Reset, or another demo.
  }

  private async noisyHighway(beat: (ms: number) => Promise<boolean>) {
    if (!(await beat(500))) return;
    this.bystander.handleSilence();
    if (!(await beat(800))) return;
    this.bystander.handleUtterance('...gaadi... wahan... (truck horn)...', 0.34);
    // Waits for the user to tap HAAN or NA (in the chat bubble or the pinned card).
  }
}
