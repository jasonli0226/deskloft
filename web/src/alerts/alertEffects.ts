import type { AgentSession } from "../types";
import { describeAlert } from "./attention.ts";

const CHIME_NOTES_HZ = [659.25, 880];
const NOTE_SPACING_S = 0.16;
const NOTE_LENGTH_S = 0.35;
const CHIME_VOLUME = 0.16;
const SILENT = 0.0001;

let audio: AudioContext | null = null;
const openNotifications = new Map<string, Notification>();

/** Browsers only allow sound after a user gesture, so call this from one. */
export async function unlockAudio(): Promise<void> {
  audio ??= new AudioContext();
  if (audio.state === "suspended") await audio.resume();
}

export function playChime(): void {
  if (audio?.state !== "running") return;
  for (const [index, frequency] of CHIME_NOTES_HZ.entries()) {
    const start = audio.currentTime + index * NOTE_SPACING_S;
    const end = start + NOTE_LENGTH_S;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(CHIME_VOLUME, start);
    gain.gain.exponentialRampToValueAtTime(SILENT, end);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(start);
    oscillator.stop(end);
  }
}

/** Resolves to whether notifications can be shown; insecure origins never can. */
export async function requestNotifications(): Promise<boolean> {
  if (!canAskForNotifications()) return false;
  return (await Notification.requestPermission()) === "granted";
}

export function notificationsAllowed(): boolean {
  return canAskForNotifications() && Notification.permission === "granted";
}

function canAskForNotifications(): boolean {
  return window.isSecureContext && "Notification" in window;
}

export function showNotification(
  session: AgentSession,
  onOpen: (sessionId: string) => void
): void {
  if (!notificationsAllowed() || document.hasFocus()) return;
  const { sessionId } = session;
  const { title, body } = describeAlert(session);
  try {
    const notification = new Notification(title, { body, tag: sessionId });
    notification.onclick = () => {
      window.focus();
      onOpen(sessionId);
      closeNotification(sessionId);
    };
    openNotifications.set(sessionId, notification);
  } catch (error) {
    // Some mobile browsers expose Notification but only allow it in service workers.
    console.warn("DeskLoft could not show a notification", error);
  }
}

export function closeNotification(sessionId: string): void {
  openNotifications.get(sessionId)?.close();
  openNotifications.delete(sessionId);
}
