import { useSyncExternalStore } from "react";
import type { LinkMove } from "../control/terminalLinks.ts";
import { closeNotification } from "./alertEffects.ts";

const MUTED_KEY = "deskloft.mutedSessions";
const MAX_STORED_IDS = 200;

type Listener = () => void;

let mutedSet: Set<string> = loadMuted();
const listeners = new Set<Listener>();

function loadMuted(): Set<string> {
  try {
    const raw = window.localStorage.getItem(MUTED_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((v): v is string => typeof v === "string" && v.length > 0)
    );
  } catch {
    return new Set();
  }
}

function saveMuted(next: Set<string>): void {
  try {
    const list = [...next].slice(-MAX_STORED_IDS);
    window.localStorage.setItem(MUTED_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage access errors; mute choice remains in memory.
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function isSessionMuted(sessionId: string): boolean {
  return mutedSet.has(sessionId);
}

export function setSessionMuted(sessionId: string, muted: boolean): void {
  const currentlyMuted = mutedSet.has(sessionId);
  if (currentlyMuted === muted) return;

  const next = new Set(mutedSet);
  if (muted) {
    next.add(sessionId);
    closeNotification(sessionId);
  } else {
    next.delete(sessionId);
  }
  mutedSet = next;
  saveMuted(next);
  emit();
}

/** The new session of a terminal is muted exactly if the previous one was. */
export function moveSessionMutes(moves: LinkMove[]): void {
  const muted = moves.filter((move) => mutedSet.has(move.from));
  for (const { from, to } of moves) {
    setSessionMuted(from, false);
    setSessionMuted(to, false);
  }
  for (const { to } of muted) setSessionMuted(to, true);
}

export function toggleSessionMuted(sessionId: string): boolean {
  const next = !mutedSet.has(sessionId);
  setSessionMuted(sessionId, next);
  return next;
}

export function subscribeMutedSessions(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSessionMuted(sessionId: string): boolean {
  return useSyncExternalStore(
    subscribeMutedSessions,
    () => mutedSet.has(sessionId),
    () => false
  );
}
