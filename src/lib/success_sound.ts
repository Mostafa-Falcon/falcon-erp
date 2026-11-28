import { SettingsRepository } from '@/modules/settings/settings_repository';

export type SuccessSoundKind = 'sale' | 'purchase' | 'cart_add';

type Note = {
  frequency: number;
  type: OscillatorType;
  start: number;
  duration: number;
  gain?: number; // per-note scale so a chord can be loud without clipping
};

const RING_URL = '/Ring.ogg';
const RING_GAIN = 1.4; // owner-supplied clip is played above unity so it is clearly audible
let cachedRingBuffer: AudioBuffer | null = null;

/** Per-event setting keys. Absent values fall back to the defaults below. */
const SOUND_KEYS: Record<SuccessSoundKind, string> = {
  sale: 'sale_success_sound',
  purchase: 'purchase_success_sound',
  cart_add: 'cart_add_sound',
};

const DEFAULT_THEME: Record<SuccessSoundKind, string> = {
  sale: 'ring',
  purchase: 'ring',
  cart_add: 'ring',
};

const THEMES: Record<string, Note[]> = {
  // Cash-drawer bell: short mechanical tap + bright two-ding chime.
  // Per-note gains keep the combined peak below clipping while sounding loud.
  cashier: [
    { frequency: 330, type: 'triangle', start: 0, duration: 0.05, gain: 0.25 },
    { frequency: 1046.5, type: 'sine', start: 0.03, duration: 0.3, gain: 0.5 },
    { frequency: 1567.98, type: 'sine', start: 0.04, duration: 0.28, gain: 0.25 },
    { frequency: 2093, type: 'sine', start: 0.05, duration: 0.2, gain: 0.1 },
    { frequency: 1318.51, type: 'sine', start: 0.2, duration: 0.26, gain: 0.42 },
  ],
  // Ascending, bright triad — confirms a completed sale.
  chime: [
    { frequency: 523.25, type: 'sine', start: 0, duration: 0.16 },
    { frequency: 659.25, type: 'sine', start: 0.12, duration: 0.16 },
    { frequency: 783.99, type: 'sine', start: 0.24, duration: 0.22 },
  ],
  // Two-step register "ka-ching" — confirms stock/money in on purchases.
  register: [
    { frequency: 587.33, type: 'triangle', start: 0, duration: 0.13 },
    { frequency: 880, type: 'triangle', start: 0.11, duration: 0.16 },
    { frequency: 1174.66, type: 'triangle', start: 0.24, duration: 0.2 },
  ],
  pulse: [
    { frequency: 440, type: 'sine', start: 0, duration: 0.12 },
    { frequency: 880, type: 'sine', start: 0.1, duration: 0.2 },
  ],
  classic: [
    { frequency: 1046.5, type: 'square', start: 0, duration: 0.2 },
  ],
  // Very short two-tap click — confirms a product landed in the POS cart.
  click: [
    { frequency: 740, type: 'sine', start: 0, duration: 0.06 },
    { frequency: 990, type: 'sine', start: 0.055, duration: 0.08 },
  ],
};

async function readSetting(orgId: string, key: string): Promise<string | undefined> {
  // localStorage mirrors freshly saved settings, so the next operation already uses the new value.
  if (typeof window !== 'undefined') {
    const local = localStorage.getItem(`falcon_${key}`);
    if (local !== null) return local;
  }
  if (!orgId) return undefined;
  try {
    const settings = await SettingsRepository.getAppSettings(orgId);
    return settings.find((s) => s.id === key)?.value;
  } catch {
    return undefined;
  }
}

/**
 * Plays a short confirmation tone after a sale or purchase is successfully saved.
 * Must never break the save flow — all failures are swallowed on purpose.
 */
export async function playSuccessSound(kind: SuccessSoundKind, orgId: string): Promise<void> {
  if (typeof window === 'undefined') return;

  try {
    const [enabled, theme] = await Promise.all([
      readSetting(orgId, 'enable_sounds'),
      readSetting(orgId, SOUND_KEYS[kind]),
    ]);
    if (enabled === 'false' || theme === 'off') return;

    const resolvedTheme = theme || DEFAULT_THEME[kind];
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;

    // Owner-supplied clip: decode once, then play it louder than unity.
    // If decoding fails for any browser, fall back to the generated cashier tone.
    if (resolvedTheme === 'ring') {
      let played = false;
      try {
        const ringCtx = new AudioCtor();
        if (ringCtx.state === 'suspended') await ringCtx.resume();
        if (!cachedRingBuffer) {
          const response = await fetch(RING_URL);
          if (response.ok) {
            cachedRingBuffer = await ringCtx.decodeAudioData(await response.arrayBuffer());
          }
        }
        if (cachedRingBuffer) {
          const source = ringCtx.createBufferSource();
          const boost = ringCtx.createGain();
          boost.gain.value = RING_GAIN;
          source.buffer = cachedRingBuffer;
          source.connect(boost);
          boost.connect(ringCtx.destination);
          source.onended = () => void ringCtx.close();
          source.start();
          played = true;
        }
      } catch {
        cachedRingBuffer = null;
      }
      if (played) return;
    }

    const fallbackTheme = resolvedTheme === 'ring' ? 'cashier' : resolvedTheme;
    const notes = THEMES[fallbackTheme] || THEMES['cashier'];
    if (notes.length === 0) return;

    const ctx = new AudioCtor();
    if (ctx.state === 'suspended') await ctx.resume();

    const now = ctx.currentTime;
    const peakGain = kind === 'cart_add' ? 0.48 : 0.68;
    let lastOscillator: OscillatorNode | null = null;

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type;
      osc.frequency.setValueAtTime(note.frequency, now + note.start);
      const notePeak = peakGain * (note.gain ?? 1);
      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(notePeak, now + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.duration);
      lastOscillator = osc;
    }

    // Release the AudioContext as soon as the tone finishes (no lingering resources).
    if (lastOscillator) lastOscillator.onended = () => void ctx.close();
  } catch {
    // Audio is best-effort; the document is already saved at this point.
  }
}

/** Short confirmation tone when an item is added to the POS cart. */
export function playCartAddSound(orgId: string): Promise<void> {
  return playSuccessSound('cart_add', orgId);
}
