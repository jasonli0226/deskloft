import { useSyncExternalStore } from "react";
import type { AgentSession } from "../types.ts";
import { closeNotification } from "./alertEffects.ts";
import { mutedIds, mutesAfter, newMute, parseMute, withoutMute, type Mute } from "./mutes.ts";

const MUTED_KEY = "deskloft.mutedSessions";
const MAX_STORED_MUTES = 200;

type Listener = () => void;
type Sessions = Record<string, AgentSession>;

let mutes: Mute[] = loadMutes();
let mutedSet: Set<string> = mutedIds(mutes);
/** The sessions of the last message, which tell the terminal of a session that gets muted. */
let known: Sessions = {};
const listeners = new Set<Listener>();

function loadMutes(): Mute[] {
  try {
    const raw = window.localStorage.getItem(MUTED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(parseMute).filter((mute) => mute !== null);
  } catch {
    return [];
  }
}

function saveMutes(next: Mute[]): void {
  try {
    window.localStorage.setItem(MUTED_KEY, JSON.stringify(next.slice(-MAX_STORED_MUTES)));
  } catch {
    // Ignore storage access errors; mute choice remains in memory.
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

function replaceMutes(next: Mute[]): void {
  if (JSON.stringify(next) === JSON.stringify(mutes)) return;
  const previous = mutedSet;
  mutes = next;
  mutedSet = mutedIds(next);
  for (const sessionId of mutedSet) {
    if (!previous.has(sessionId)) closeNotification(sessionId);
  }
  saveMutes(next);
  emit();
}

export function isSessionMuted(sessionId: string): boolean {
  return mutedSet.has(sessionId);
}

export function setSessionMuted(sessionId: string, muted: boolean): void {
  if (muted && mutedSet.has(sessionId)) return;
  const mute = newMute(sessionId, known[sessionId]?.terminalId);
  const others = withoutMute(mutes, mute);
  replaceMutes(muted ? [...others, mute] : others);
}

/** Keeps the mutes with their agents when the sessions change from `before` to `after`. */
export function followMutes(before: Sessions, after: Sessions, isLive = false): void {
  known = after;
  replaceMutes(mutesAfter(mutes, before, after, isLive));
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
