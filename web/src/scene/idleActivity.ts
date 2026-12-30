import type { Vec3 } from "./room.ts";

export type IdleActivity =
  | "sleeping"
  | "phone"
  | "coffee"
  | "music"
  | "stretch";

export type IdleExpressionKind =
  | "sleeping"
  | "phone"
  | "cozy_sip"
  | "vibing"
  | "yawn"
  | "sleepy"
  | "blink";

export interface IdleActivityMeta {
  id: IdleActivity;
  label: string;
  badge: string;
  description: string;
  requiresSeat: boolean;
}

export const IDLE_ACTIVITIES: readonly IdleActivity[] = [
  "sleeping",
  "phone",
  "coffee",
  "music",
  "stretch",
];

export const IDLE_ACTIVITY_META: Record<IdleActivity, IdleActivityMeta> = {
  sleeping: {
    id: "sleeping",
    label: "Napping",
    badge: "NAPPING",
    description: "Catching Zzzs with a cozy snore",
    requiresSeat: true,
  },
  phone: {
    id: "phone",
    label: "Phone",
    badge: "PHONE",
    description: "Scrolling on a glowing phone",
    requiresSeat: false,
  },
  coffee: {
    id: "coffee",
    label: "Coffee",
    badge: "COFFEE",
    description: "Sipping a hot mug of coffee",
    requiresSeat: false,
  },
  music: {
    id: "music",
    label: "Vibing",
    badge: "VIBING",
    description: "Listening to lo-fi beats with headphones",
    requiresSeat: false,
  },
  stretch: {
    id: "stretch",
    label: "Stretching",
    badge: "STRETCH",
    description: "Taking a big stretch and yawn",
    requiresSeat: false,
  },
};

export interface IdlePose {
  bodyY: number;
  breathe: number;
  headRot: Vec3;
  leftArmRot: Vec3;
  rightArmRot: Vec3;
  snoreBubbleScale: number;
  sipAmount: number;
  stretchAmount: number;
  phoneTap: number;
  isYawning: boolean;
}

const MIN_CYCLE_MS = 18_000;
const CYCLE_SPREAD_MS = 10_000;

/**
 * Base X rotation (radians) for HandheldPhone. Because the screen lies on the
 * phone's local -Z face, a positive X rotation maps its normal to
 * (0, sin θ, -cos θ), aiming the screen upward (+Y) and back (-Z) toward the
 * avatar's eyes instead of toward the floor.
 */
export const HANDHELD_PHONE_BASE_TILT_X = 0.78;

export function handheldPhoneTiltX(phoneTap: number): number {
  return HANDHELD_PHONE_BASE_TILT_X + phoneTap * 0.05;
}

export function allowedIdleActivities(seated: boolean): readonly IdleActivity[] {
  if (seated) return IDLE_ACTIVITIES;
  return IDLE_ACTIVITIES.filter((id) => !IDLE_ACTIVITY_META[id].requiresSeat);
}

/** Deterministic FNV-1a 32-bit hash for per-session animation offsets and variety. */
export function hashSessionSeed(sessionId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < sessionId.length; i += 1) {
    hash ^= sessionId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function idleCycleDurationMs(sessionId: string): number {
  const seed = hashSessionSeed(sessionId);
  return MIN_CYCLE_MS + (seed % (CYCLE_SPREAD_MS + 1));
}

export function pickIdleActivity(
  sessionId: string,
  seated: boolean,
  cycleIndex: number,
  seatIndex = 0
): IdleActivity {
  const pool = allowedIdleActivities(seated);
  const seed = hashSessionSeed(sessionId);
  const safeCycle = Math.max(0, Math.floor(cycleIndex));
  const safeSeat = Math.max(0, Math.floor(seatIndex));
  const index = (seed + safeSeat + safeCycle) % pool.length;
  return pool[index];
}

export function resolveIdleActivity(opts: {
  sessionId: string;
  seated: boolean;
  cycleIndex: number;
  seatIndex?: number;
  override?: IdleActivity | null;
}): IdleActivity {
  if (opts.override) return opts.override;
  return pickIdleActivity(
    opts.sessionId,
    opts.seated,
    opts.cycleIndex,
    opts.seatIndex ?? 0
  );
}

export function idleBadgeText(
  activity: IdleActivity,
  isSubagent: boolean
): string {
  const prefix = isSubagent ? "IDLE" : "LOUNGE";
  return `${prefix} · ${IDLE_ACTIVITY_META[activity].badge}`;
}

export function idleActivityExpression(
  activity: IdleActivity,
  blinking: boolean,
  isYawning: boolean
): IdleExpressionKind {
  switch (activity) {
    case "sleeping":
      return "sleeping";
    case "phone":
      return blinking ? "blink" : "phone";
    case "coffee":
      return "cozy_sip";
    case "music":
      return "vibing";
    case "stretch":
      return isYawning ? "yawn" : "sleepy";
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function pulseWindow(
  phase: number,
  riseStart: number,
  holdStart: number,
  holdEnd: number,
  fallEnd: number
): number {
  if (phase <= riseStart || phase >= fallEnd) return 0;
  if (phase < holdStart) return smoothstep(riseStart, holdStart, phase);
  if (phase <= holdEnd) return 1;
  return 1 - smoothstep(holdEnd, fallEnd, phase);
}

function positiveMod(value: number, period: number): number {
  return ((value % period) + period) % period;
}

export function computeIdlePose(
  activity: IdleActivity,
  t: number,
  seedOffset: number
): IdlePose {
  const baseBreathe = Math.sin(t * 2.4 + seedOffset) * 0.022;

  switch (activity) {
    case "sleeping": {
      const snoreWave = Math.sin(t * 1.45 + seedOffset);
      const snoreNorm = (snoreWave + 1) * 0.5;
      const snoreBubbleScale = 0.28 + Math.pow(snoreNorm, 1.35) * 0.72;
      const snoreTremble =
        snoreNorm > 0.85 ? Math.sin(t * 18 + seedOffset) * 0.015 : 0;

      return {
        bodyY: 0,
        breathe: snoreWave * 0.044,
        headRot: [
          0.24 + snoreNorm * 0.08,
          0.06,
          0.24 + Math.sin(t * 0.65 + seedOffset) * 0.04 + snoreTremble,
        ],
        leftArmRot: [-0.32, 0, -0.22],
        rightArmRot: [-0.32, 0, 0.22],
        snoreBubbleScale,
        sipAmount: 0,
        stretchAmount: 0,
        phoneTap: 0,
        isYawning: false,
      };
    }

    case "phone": {
      const burstGate = Math.sin(t * 1.15 + seedOffset) > -0.25 ? 1 : 0;
      const phoneTap =
        burstGate * Math.pow(Math.max(0, Math.sin(t * 5.6 + seedOffset)), 2);

      return {
        bodyY: 0,
        breathe: baseBreathe,
        headRot: [
          0.27 + Math.sin(t * 1.6 + seedOffset) * 0.035,
          Math.sin(t * 0.85 + seedOffset) * 0.06,
          Math.sin(t * 1.25 + seedOffset) * 0.04,
        ],
        leftArmRot: [
          -1.22 + Math.sin(t * 1.8 + seedOffset) * 0.03,
          0,
          0.36,
        ],
        rightArmRot: [
          -1.24 - phoneTap * 0.14,
          0,
          -0.36 + phoneTap * 0.05,
        ],
        snoreBubbleScale: 0,
        sipAmount: 0,
        stretchAmount: 0,
        phoneTap,
        isYawning: false,
      };
    }

    case "coffee": {
      const cycle = positiveMod(t + seedOffset, 6.4) / 6.4;
      const sipAmount = pulseWindow(cycle, 0.34, 0.5, 0.68, 0.84);

      return {
        bodyY: 0,
        breathe: baseBreathe,
        headRot: [
          0.05 - sipAmount * 0.2,
          Math.sin(t * 0.75 + seedOffset) * 0.14 * (1 - sipAmount * 0.75),
          Math.sin(t * 1.05 + seedOffset) * 0.05,
        ],
        leftArmRot: [-0.42, 0, -0.24],
        rightArmRot: [
          -1.06 - sipAmount * 0.76,
          0,
          -0.18 - sipAmount * 0.26,
        ],
        snoreBubbleScale: 0,
        sipAmount,
        stretchAmount: 0,
        phoneTap: 0,
        isYawning: false,
      };
    }

    case "music": {
      const beat = Math.sin(t * 6.2 + seedOffset);
      const halfBeat = Math.sin(t * 3.1 + seedOffset);
      const bounce = Math.abs(halfBeat) * 0.052;

      return {
        bodyY: bounce,
        breathe: beat * 0.024,
        headRot: [
          0.05 + beat * 0.12,
          halfBeat * 0.14,
          halfBeat * 0.18,
        ],
        leftArmRot: [-0.6 + beat * 0.14, 0, -0.22],
        rightArmRot: [-0.6 - beat * 0.14, 0, 0.22],
        snoreBubbleScale: 0,
        sipAmount: 0,
        stretchAmount: 0,
        phoneTap: 0,
        isYawning: false,
      };
    }

    case "stretch": {
      const cycle = positiveMod(t + seedOffset, 7.6) / 7.6;
      const stretchAmount = pulseWindow(cycle, 0.22, 0.42, 0.66, 0.84);
      const wiggle = stretchAmount * Math.sin(t * 5.2 + seedOffset) * 0.06;

      return {
        bodyY: stretchAmount * 0.04,
        breathe: baseBreathe + stretchAmount * 0.075,
        headRot: [
          -0.28 * stretchAmount + Math.sin(t * 1.1 + seedOffset) * 0.04,
          0,
          wiggle,
        ],
        leftArmRot: [
          -0.45 - stretchAmount * 2.22,
          0,
          -0.24 - stretchAmount * 0.24 + wiggle,
        ],
        rightArmRot: [
          -0.45 - stretchAmount * 2.22,
          0,
          0.24 + stretchAmount * 0.24 + wiggle,
        ],
        snoreBubbleScale: 0,
        sipAmount: 0,
        stretchAmount,
        phoneTap: 0,
        isYawning: stretchAmount > 0.62,
      };
    }
  }
}
