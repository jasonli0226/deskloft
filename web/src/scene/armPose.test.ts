import assert from "node:assert/strict";
import test from "node:test";
import {
  ARM_FOREARM_LENGTH,
  ARM_HAND_LENGTH,
  ARM_SHOULDER_X,
  ARM_SHOULDER_Y,
  ARM_UPPER_LENGTH,
  computeArmPoints,
  computeArmsPose,
} from "./armPose.ts";

test("arm dimensions are balanced and positive with forward-bending elbow kinematics", () => {
  assert.ok(ARM_UPPER_LENGTH > 0.12 && ARM_UPPER_LENGTH < 0.22);
  assert.ok(ARM_FOREARM_LENGTH > 0.12 && ARM_FOREARM_LENGTH < 0.2);
  assert.ok(ARM_HAND_LENGTH > 0.06 && ARM_HAND_LENGTH < 0.12);

  const straight = computeArmPoints(
    { shoulderX: 0, shoulderZ: 0, elbowX: 0, elbowZ: 0, wristX: 0 },
    "right"
  );
  assert.equal(straight.shoulder[0], ARM_SHOULDER_X);
  assert.equal(straight.shoulder[1], ARM_SHOULDER_Y);
  assert.ok(
    Math.abs(
      straight.tip[1] -
        (ARM_SHOULDER_Y - ARM_UPPER_LENGTH - ARM_FOREARM_LENGTH - ARM_HAND_LENGTH)
    ) < 1e-6
  );

  const bent = computeArmPoints(
    { shoulderX: 0, shoulderZ: 0, elbowX: -Math.PI / 2, elbowZ: 0, wristX: 0 },
    "right"
  );
  assert.ok(bent.wrist[2] > bent.elbow[2] + ARM_FOREARM_LENGTH * 0.95);
});

test("desk work poses bend elbows and keep mittens above the desk top", () => {
  const deskTopY = 0.658;
  const handHalfThickness = 0.038;

  for (const state of ["coding", "terminal", "reading", "browsing"] as const) {
    for (let i = 0; i < 16; i += 1) {
      const pose = computeArmsPose({
        walking: false,
        state,
        t: i * 0.12,
        seedOffset: 0,
        reducedMotion: false,
      });

      for (const side of ["left", "right"] as const) {
        const joints = pose[side];
        const pts = computeArmPoints(joints, side);
        assert.ok(joints.elbowX < -0.5, `${state} ${side} elbow should bend forward`);
        assert.ok(
          pts.wrist[1] - handHalfThickness >= deskTopY - 0.005,
          `${state} ${side} wrist should clear desk top (${deskTopY}), got ${pts.wrist[1]}`
        );
        assert.ok(
          pts.tip[1] - handHalfThickness >= deskTopY - 0.005,
          `${state} ${side} mitten should clear desk top (${deskTopY}), got ${pts.tip[1]}`
        );
        assert.ok(
          pts.tip[2] > 0.34,
          `${state} ${side} mitten should reach onto desk mat, got z=${pts.tip[2]}`
        );
      }
    }
  }
});

test("thinking pose bends the right elbow up into a chin-rest gesture", () => {
  const pose = computeArmsPose({
    walking: false,
    state: "thinking",
    t: 0.4,
    seedOffset: 0,
    reducedMotion: false,
  });

  const right = computeArmPoints(pose.right, "right");
  assert.ok(pose.right.elbowX < -1.1, "thinking right elbow should bend sharply upward");
  assert.ok(
    right.tip[1] >= 0.82 && right.tip[1] <= 1.0,
    `thinking right hand should rest near chin height, got y=${right.tip[1]}`
  );
  assert.ok(
    right.tip[0] >= -0.02 && right.tip[0] <= 0.18,
    `thinking right hand should angle inward toward chin, got x=${right.tip[0]}`
  );
  assert.ok(
    right.tip[2] >= 0.18 && right.tip[2] <= 0.38,
    `thinking right hand should sit near front of chin, got z=${right.tip[2]}`
  );
});

test("phone idle pose cradles both outer edges of the handheld phone without crossing the center", () => {
  const pose = computeArmsPose({
    walking: false,
    state: "idle",
    idleActivity: "phone",
    t: 1.0,
    seedOffset: 0,
    reducedMotion: false,
    phoneTap: 0.5,
  });

  const left = computeArmPoints(pose.left, "left");
  const right = computeArmPoints(pose.right, "right");

  assert.ok(pose.left.elbowX < -0.7 && pose.right.elbowX < -0.7);
  // Phone is centered at (0, 0.72, 0.32) with half-width 0.085.
  assert.ok(
    left.tip[0] <= -0.08 && left.tip[0] >= -0.2,
    `left hand should cradle left phone edge, got x=${left.tip[0]}`
  );
  assert.ok(
    right.tip[0] >= 0.08 && right.tip[0] <= 0.2,
    `right hand should cradle right phone edge, got x=${right.tip[0]}`
  );
  assert.ok(
    left.tip[1] >= 0.64 && left.tip[1] <= 0.82 && right.tip[1] >= 0.64 && right.tip[1] <= 0.82,
    `hands should sit near phone height (0.72), got L=${left.tip[1]} R=${right.tip[1]}`
  );
  assert.ok(
    left.tip[2] >= 0.24 && left.tip[2] <= 0.42 && right.tip[2] >= 0.24 && right.tip[2] <= 0.42,
    `hands should sit near phone depth (0.32), got L=${left.tip[2]} R=${right.tip[2]}`
  );
});

test("coffee idle pose lifts the right hand closer to the mouth when sipping", () => {
  const resting = computeArmsPose({
    walking: false,
    state: "idle",
    idleActivity: "coffee",
    t: 1.0,
    seedOffset: 0,
    reducedMotion: false,
    sipAmount: 0,
  });
  const sipping = computeArmsPose({
    walking: false,
    state: "idle",
    idleActivity: "coffee",
    t: 1.0,
    seedOffset: 0,
    reducedMotion: false,
    sipAmount: 1,
  });

  const restPts = computeArmPoints(resting.right, "right");
  const sipPts = computeArmPoints(sipping.right, "right");

  assert.ok(
    sipPts.wrist[1] > restPts.wrist[1] + 0.14,
    `sipping should lift right wrist toward mouth: rest=${restPts.wrist[1]} sip=${sipPts.wrist[1]}`
  );
  assert.ok(sipping.right.elbowX < resting.right.elbowX - 0.3);
});

test("walking pose swings arms out of phase with natural elbow bend and no hyper-extension", () => {
  const samples = Array.from({ length: 24 }, (_, i) =>
    computeArmsPose({
      walking: true,
      state: "idle",
      t: i * 0.05,
      seedOffset: 0,
      reducedMotion: false,
    })
  );

  const leftShoulders = samples.map((p) => p.left.shoulderX);
  assert.ok(Math.max(...leftShoulders) > 0.35);
  assert.ok(Math.min(...leftShoulders) < -0.35);
  assert.ok(
    samples.every((p) => Math.abs(p.left.shoulderX + p.right.shoulderX) < 1e-6),
    "walking shoulders should swing symmetrically out of phase"
  );
  assert.ok(
    samples.every((p) => p.left.elbowX <= 0 && p.right.elbowX <= 0),
    "elbows should only bend forward (<= 0)"
  );
});

test("reducedMotion holds deterministic static arm poses across time", () => {
  for (const state of ["coding", "thinking", "waiting_approval", "idle"] as const) {
    const a = computeArmsPose({
      walking: false,
      state,
      idleActivity: "music",
      t: 0.2,
      seedOffset: 0.4,
      reducedMotion: true,
    });
    const b = computeArmsPose({
      walking: false,
      state,
      idleActivity: "music",
      t: 5.7,
      seedOffset: 0.4,
      reducedMotion: true,
    });
    assert.deepEqual(a, b, `reducedMotion should freeze ${state} arm pose`);
  }
});
