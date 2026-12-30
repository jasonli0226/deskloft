import assert from "node:assert/strict";
import test from "node:test";
import {
  HANDHELD_PHONE_BASE_TILT_X,
  IDLE_ACTIVITIES,
  IDLE_ACTIVITY_META,
  allowedIdleActivities,
  computeIdlePose,
  handheldPhoneTiltX,
  hashSessionSeed,
  idleActivityExpression,
  idleBadgeText,
  idleCycleDurationMs,
  pickIdleActivity,
  resolveIdleActivity,
  type IdleActivity,
} from "./idleActivity.ts";

test("exposes all five idle activities with complete metadata", () => {
  assert.deepEqual(IDLE_ACTIVITIES, [
    "sleeping",
    "phone",
    "coffee",
    "music",
    "stretch",
  ]);
  for (const id of IDLE_ACTIVITIES) {
    const meta = IDLE_ACTIVITY_META[id];
    assert.equal(meta.id, id);
    assert.ok(meta.label.length > 0);
    assert.ok(meta.badge.length > 0);
  }
});

test("excludes seated-only activities like sleeping when standing", () => {
  const seated = allowedIdleActivities(true);
  const standing = allowedIdleActivities(false);

  assert.ok(seated.includes("sleeping"));
  assert.equal(seated.length, IDLE_ACTIVITIES.length);
  assert.ok(!standing.includes("sleeping"));
  assert.ok(standing.includes("phone"));
  assert.ok(standing.includes("coffee"));
  assert.ok(standing.includes("music"));
  assert.ok(standing.includes("stretch"));
});

test("rotates cleanly through all allowed activities without immediate repeats", () => {
  const allowed = allowedIdleActivities(true);
  const seen = new Set<IdleActivity>();
  let prev: IdleActivity | null = null;

  for (let cycle = 0; cycle < allowed.length; cycle += 1) {
    const next = pickIdleActivity("claude-session-1", true, cycle, 0);
    assert.notEqual(next, prev);
    seen.add(next);
    prev = next;
  }
  assert.equal(seen.size, allowed.length);
});

test("gives adjacent lounge seats different initial activities for the same hash bucket", () => {
  const seat0 = pickIdleActivity("same-id", true, 0, 0);
  const seat1 = pickIdleActivity("same-id", true, 0, 1);
  assert.notEqual(seat0, seat1);
});

test("honors explicit user override even on non-seated spots", () => {
  const resolved = resolveIdleActivity({
    sessionId: "s-1",
    seated: false,
    cycleIndex: 0,
    seatIndex: 3,
    override: "sleeping",
  });
  assert.equal(resolved, "sleeping");

  const fallback = resolveIdleActivity({
    sessionId: "s-1",
    seated: false,
    cycleIndex: 0,
    seatIndex: 3,
    override: null,
  });
  assert.notEqual(fallback, "sleeping");
});

test("produces deterministic staggered cycle durations within expected bounds", () => {
  const a = idleCycleDurationMs("session-alpha");
  const b = idleCycleDurationMs("session-beta");
  assert.equal(a, idleCycleDurationMs("session-alpha"));
  assert.ok(a >= 18_000 && a <= 28_000);
  assert.ok(b >= 18_000 && b <= 28_000);
  assert.notEqual(hashSessionSeed("session-alpha"), hashSessionSeed("session-beta"));
});

test("formats overhead badge labels for primary lounge agents vs sub-agents", () => {
  assert.equal(idleBadgeText("sleeping", false), "LOUNGE · NAPPING");
  assert.equal(idleBadgeText("phone", false), "LOUNGE · PHONE");
  assert.equal(idleBadgeText("coffee", false), "LOUNGE · COFFEE");
  assert.equal(idleBadgeText("music", false), "LOUNGE · VIBING");
  assert.equal(idleBadgeText("stretch", false), "LOUNGE · STRETCH");
  assert.equal(idleBadgeText("sleeping", true), "IDLE · NAPPING");
});

test("maps idle activities and blink/yawn phases to appropriate face expressions", () => {
  // Sleeping eyes stay shut even on blink ticks
  assert.equal(idleActivityExpression("sleeping", false, false), "sleeping");
  assert.equal(idleActivityExpression("sleeping", true, false), "sleeping");

  // Phone can blink naturally while looking at the screen
  assert.equal(idleActivityExpression("phone", false, false), "phone");
  assert.equal(idleActivityExpression("phone", true, false), "blink");

  // Coffee and music keep cheerful/cozy faces
  assert.equal(idleActivityExpression("coffee", false, false), "cozy_sip");
  assert.equal(idleActivityExpression("music", false, false), "vibing");

  // Stretch switches to yawn at peak stretch and relaxes otherwise
  assert.equal(idleActivityExpression("stretch", false, true), "yawn");
  assert.equal(idleActivityExpression("stretch", true, true), "yawn");
  assert.equal(idleActivityExpression("stretch", false, false), "sleepy");
});

test("computeIdlePose produces distinct, physically sensible animation signals", () => {
  // Sleeping: head nods forward/sideways and snore bubble inflates rhythmically
  const sleepSamples = [0, 0.7, 1.4, 2.1, 2.8].map((t) =>
    computeIdlePose("sleeping", t, 0)
  );
  const bubbleScales = sleepSamples.map((p) => p.snoreBubbleScale);
  assert.ok(Math.max(...bubbleScales) > 0.75);
  assert.ok(Math.min(...bubbleScales) < 0.45);
  assert.ok(sleepSamples.every((p) => p.headRot[0] > 0.12));

  // Phone: both arms raised forward to hold phone, head tilted down toward screen
  const phonePose = computeIdlePose("phone", 1.2, 0);
  assert.ok(phonePose.leftArmRot[0] < -0.95);
  assert.ok(phonePose.rightArmRot[0] < -0.95);
  assert.ok(phonePose.headRot[0] > 0.18);
  assert.equal(phonePose.snoreBubbleScale, 0);

  // Coffee: periodic sip raises the right arm higher than its resting hold
  const coffeeSamples = Array.from({ length: 40 }, (_, i) =>
    computeIdlePose("coffee", i * 0.25, 0)
  );
  const sipValues = coffeeSamples.map((p) => p.sipAmount);
  const minRightArmX = Math.min(...coffeeSamples.map((p) => p.rightArmRot[0]));
  const maxRightArmX = Math.max(...coffeeSamples.map((p) => p.rightArmRot[0]));
  assert.ok(Math.max(...sipValues) > 0.85);
  assert.ok(Math.min(...sipValues) < 0.05);
  assert.ok(maxRightArmX - minRightArmX > 0.45);

  // Music: rhythmic vertical bounce and head groove
  const musicSamples = Array.from({ length: 16 }, (_, i) =>
    computeIdlePose("music", i * 0.15, 0)
  );
  assert.ok(Math.max(...musicSamples.map((p) => p.bodyY)) > 0.03);
  assert.ok(
    Math.max(...musicSamples.map((p) => Math.abs(p.headRot[2]))) > 0.12
  );

  // Stretch: periodically raises both arms overhead and triggers yawn phase
  const stretchSamples = Array.from({ length: 40 }, (_, i) =>
    computeIdlePose("stretch", i * 0.25, 0)
  );
  const minStretchArmX = Math.min(
    ...stretchSamples.map((p) => p.leftArmRot[0])
  );
  assert.ok(minStretchArmX < -2.3);
  assert.ok(stretchSamples.some((p) => p.isYawning));
  assert.ok(stretchSamples.some((p) => !p.isYawning));
});

test("handheld phone tilt aims the -Z screen normal upward toward the avatar head", () => {
  // Avatar head sits at (0, 1.2, 0.02); phone sits in front at (0, 0.72, 0.32).
  const toHeadY = 1.2 - 0.72;
  const toHeadZ = 0.02 - 0.32;
  const toHeadLen = Math.hypot(toHeadY, toHeadZ);
  const unitToHeadY = toHeadY / toHeadLen;
  const unitToHeadZ = toHeadZ / toHeadLen;

  assert.equal(handheldPhoneTiltX(0), HANDHELD_PHONE_BASE_TILT_X);

  for (const phoneTap of [0, 0.5, 1]) {
    const tiltX = handheldPhoneTiltX(phoneTap);
    // Rotating local screen normal (0, 0, -1) around X yields (0, sin(tiltX), -cos(tiltX)).
    const screenNormalY = Math.sin(tiltX);
    const screenNormalZ = -Math.cos(tiltX);

    assert.ok(screenNormalY > 0.5, `expected screen normal +Y, got ${screenNormalY}`);
    assert.ok(screenNormalZ < -0.5, `expected screen normal -Z, got ${screenNormalZ}`);

    const alignment = screenNormalY * unitToHeadY + screenNormalZ * unitToHeadZ;
    assert.ok(alignment > 0.9, `expected screen aimed at avatar head, dot=${alignment}`);
  }
});
