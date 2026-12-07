import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ALERT_VOICE, buildAlertTwiml, handleCall, parseAlert, resetCallCooldown } from '../call/trigger';
import { guideMediaUrl, handleWhatsApp, resetWhatsAppRate } from '../whatsapp/send';

const callEnv = { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM_NUMBER: '+10000000000', DEMO_TO_NUMBER: '+919999999999' };
const waEnv = { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_WHATSAPP_FROM: '+14155238886', DEMO_WHATSAPP_TO: '+919999999999' };
const ok = () => new Response('{"sid":"CA1"}', { status: 201, headers: { 'content-type': 'application/json' } });
const form = (f: ReturnType<typeof vi.fn>) => new URLSearchParams((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);

beforeEach(() => {
  resetCallCooldown();
  resetWhatsAppRate();
});

describe('api/call/trigger', () => {
  it('is off (503) without all four Twilio env vars', async () => {
    const f = vi.fn();
    expect((await handleCall({ flags: [], cpr: false }, { TWILIO_ACCOUNT_SID: 'AC1' }, f)).status).toBe(503);
    expect(f).not.toHaveBeenCalled();
  });

  it('calls only DEMO_TO_NUMBER with Hindi TwiML read by Polly.Aditi', async () => {
    const f = vi.fn(async () => ok());
    const r = await handleCall({ caseId: 'GH-1', lat: 12.85, lng: 77.66, flags: ['not_breathing', 'suspected_head_injury'], cpr: true, To: '+1555' }, callEnv, f, 1000);
    expect(r).toEqual({ status: 200, body: { ok: true, sid: 'CA1' } });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC1/Calls.json');
    expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${btoa('AC1:t')}`);
    const p = form(f);
    expect(p.get('To')).toBe('+919999999999');
    expect(p.get('From')).toBe('+10000000000');
    const twiml = p.get('Twiml')!;
    expect(twiml).toContain(`<Say language="hi-IN" voice="${ALERT_VOICE}">`);
    expect(ALERT_VOICE).toBe('Polly.Aditi');
    expect(twiml).toContain('सिर में चोट की आशंका');
    expect(twiml).toContain('सीपीआर कर रहे हैं');
    expect(twiml).toContain('12.8500, 77.6600');
  });

  it('only validated fields reach TwiML (unknown flags, bad ids and markup are dropped)', () => {
    const a = parseAlert({ caseId: '<Dial>', flags: ['not_breathing', '<Play>http://x</Play>'], lat: 999, cpr: 'yes' })!;
    expect(a).toEqual({ caseId: undefined, lat: undefined, lng: undefined, flags: ['not_breathing'], cpr: false });
    expect(buildAlertTwiml(a)).not.toContain('<Play>');
  });

  it('allows one call per 60 s; a failed call does not burn the cooldown', async () => {
    const fail = vi.fn(async () => new Response('{}', { status: 500 }));
    expect((await handleCall({ flags: [], cpr: false }, callEnv, fail, 0)).status).toBe(503);
    const f = vi.fn(async () => ok());
    expect((await handleCall({ flags: [], cpr: false }, callEnv, f, 1000)).status).toBe(200);
    expect((await handleCall({ flags: [], cpr: false }, callEnv, f, 30_000)).status).toBe(429);
    expect((await handleCall({ flags: [], cpr: false }, callEnv, f, 62_000)).status).toBe(200);
  });
});

describe('api/whatsapp/send', () => {
  it('is off (503) without the sandbox env vars', async () => {
    expect((await handleWhatsApp({ text: 'x' }, {}, vi.fn())).status).toBe(503);
  });

  it('sends the speaker-labelled line to the fixed sandbox chat', async () => {
    const f = vi.fn(async () => ok());
    const r = await handleWhatsApp({ text: 'GoldenHour Voice: Kya khoon beh raha hai?' }, waEnv, f);
    expect(r.status).toBe(200);
    expect((f.mock.calls[0] as unknown as [string])[0]).toContain('/Messages.json');
    const p = form(f);
    expect(p.get('From')).toBe('whatsapp:+14155238886');
    expect(p.get('To')).toBe('whatsapp:+919999999999');
    expect(p.get('Body')).toBe('GoldenHour Voice: Kya khoon beh raha hai?');
    expect(p.get('MediaUrl')).toBeNull();
  });

  it('attaches a guide clip only from an https media host', async () => {
    expect(guideMediaUrl(undefined, 'cpr')).toBeNull();
    expect(guideMediaUrl('http://insecure.example', 'cpr')).toBeNull();
    expect(guideMediaUrl('https://cdn.example.com/guides/', 'cpr')).toBe('https://cdn.example.com/guides/cpr.mp4');
    const f = vi.fn(async () => ok());
    await handleWhatsApp({ text: 'GoldenHour Voice: CPR guide', guide: 'cpr' }, { ...waEnv, GUIDE_MEDIA_BASE_URL: 'https://cdn.example.com/guides' }, f);
    expect(form(f).get('MediaUrl')).toBe('https://cdn.example.com/guides/cpr.mp4');
  });

  it('rejects empty text and rate-limits bursts', async () => {
    const f = vi.fn(async () => ok());
    expect((await handleWhatsApp({ text: '  ' }, waEnv, f)).status).toBe(400);
    for (let i = 0; i < 40; i++) await handleWhatsApp({ text: `m${i}` }, waEnv, f, 1000);
    expect((await handleWhatsApp({ text: 'one more' }, waEnv, f, 1000)).status).toBe(429);
  });
});
