import { isSpeaking, onSpeakingChange } from './tts';

/**
 * Cross-tab "voice floor": tabs tell each other when they are speaking (BroadcastChannel), so a
 * proactive line in one tab (the EMT reading out new specialist orders, the Hub brief) waits up
 * to 8 s while another tab on the same machine is talking. Replies to a person never wait.
 */
const CHANNEL = 'goldenhour-voice-floor';
export const FLOOR_MAX_WAIT_MS = 8000;
const TAB = Math.random().toString(36).slice(2);
const speakingTabs = new Map<string, number>();
let channel: BroadcastChannel | null = null;

function ensure(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (e: MessageEvent<{ tab: string; speaking: boolean }>) => {
      if (!e.data || e.data.tab === TAB) return;
      if (e.data.speaking) speakingTabs.set(e.data.tab, Date.now());
      else speakingTabs.delete(e.data.tab);
    };
    onSpeakingChange((speaking) => channel?.postMessage({ tab: TAB, speaking }));
  } catch {
    channel = null;
  }
}

/** Another tab is speaking right now (entries older than 30 s are ignored as stale). */
export function otherTabSpeaking(now = Date.now()): boolean {
  ensure();
  for (const [tab, since] of speakingTabs) if (now - since > 30_000) speakingTabs.delete(tab);
  return speakingTabs.size > 0;
}

/** Run `fn` once neither this tab nor another is speaking (or after FLOOR_MAX_WAIT_MS). */
export function whenFloorFree(fn: () => void, maxWaitMs = FLOOR_MAX_WAIT_MS): void {
  ensure();
  const start = Date.now();
  const tick = () => {
    if ((!otherTabSpeaking() && !isSpeaking()) || Date.now() - start >= maxWaitMs) fn();
    else setTimeout(tick, 250);
  };
  tick();
}
