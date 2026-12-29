let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    audioCtx = new Ctor();
  }
  if (audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  gainPeak: number
) {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

/**
 * Plays a gentle synthesized studio chime without bundling audio files.
 */
export function playAlertChime(kind: "waiting_approval" | "error") {
  const ctx = getAudioContext();
  if (!ctx) return;

  if (kind === "waiting_approval") {
    // Warm rising fifth (C5 -> G5)
    playTone(ctx, 523.25, 0, 0.24, 0.07);
    playTone(ctx, 783.99, 0.14, 0.34, 0.065);
  } else {
    // Soft low double-note (E4 -> C4)
    playTone(ctx, 329.63, 0, 0.2, 0.07);
    playTone(ctx, 261.63, 0.16, 0.3, 0.07);
  }
}

export function notifyBackgroundAlert(
  title: string,
  body: string,
  enabled: boolean
) {
  if (!enabled || typeof window === "undefined" || !("Notification" in window)) {
    return;
  }
  if (!document.hidden || Notification.permission !== "granted") {
    return;
  }
  try {
    new Notification(title, { body });
  } catch {
    // Ignore browser notification rejections
  }
}
