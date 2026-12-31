import assert from "node:assert/strict";
import test from "node:test";
import {
  LEG_FOOT_HEIGHT,
  LEG_HIP_Y,
  LEG_SHIN_LENGTH,
  LEG_THIGH_LENGTH,
  computeLegPoints,
  computeLegsPose,
} from "./legPose.ts";

test("standing leg geometry reaches the floor cleanly with straight legs", () => {
  assert.ok(
    Math.abs(LEG_HIP_Y - (LEG_THIGH_LENGTH + LEG_SHIN_LENGTH + LEG_FOOT_HEIGHT)) < 1e-6,
    "hip height should equal thigh + shin + foot height so standing soles touch y=0"
  );

  const pose = computeLegsPose({
    posture: "standing",
    state: "idle",
    idleActivity: "coffee",
    t: 0,
    seedOffset: 0,
    reducedMotion: true,
  });

  for (const side of ["left", "right"] as const) {
    const joints = pose[side];
    const pts = computeLegPoints(joints, side);
    assert.ok(
      Math.abs(pts.sole[1]) < 0.015,
      `${side} standing sole should rest on the floor, got y=${pts.sole[1]}`
    );
    assert.ok(joints.kneeX >= 0, `${side} knee must not bend backwards`);
  }
});

test("seated pose rests thighs forward and bends knees downward clear of the seat front edge", () => {
  const pose = computeLegsPose({
    posture: "seated",
    state: "thinking",
    t: 1.2,
    seedOffset: 0,
    reducedMotion: false,
  });

  for (const side of ["left", "right"] as const) {
    const joints = pose[side];
    const pts = computeLegPoints(joints, side);

    assert.ok(joints.hipX < -1.2, `${side} seated thigh should pitch forward`);
    assert.ok(joints.kneeX > 1.0, `${side} seated knee should bend downward`);
    assert.ok(
      pts.knee[1] >= 0.4 && pts.knee[1] <= 0.48,
      `${side} knee should sit near seat cushion height, got y=${pts.knee[1]}`
    );
    assert.ok(
      pts.knee[2] > 0.22,
      `${side} knee should clear the z=0.20 chair front edge, got z=${pts.knee[2]}`
    );
    assert.ok(
      pts.ankle[1] < pts.knee[1] - 0.12,
      `${side} ankle should hang below the knee`
    );
    assert.ok(
      pts.ankle[2] >= pts.knee[2] - 0.01,
      `${side} shin should not tuck back into the seat cushion, kneeZ=${pts.knee[2]} ankleZ=${pts.ankle[2]}`
    );
    assert.ok(
      pts.sole[1] > 0.14 && pts.sole[1] < 0.3,
      `${side} seated sole should dangle above the chair base, got y=${pts.sole[1]}`
    );
  }
});

test("walking pose alternates left and right legs out of phase without hyper-extending knees", () => {
  const samples = Array.from({ length: 24 }, (_, i) =>
    computeLegsPose({
      posture: "walking",
      state: "idle",
      t: i * 0.05,
      seedOffset: 0,
      reducedMotion: false,
    })
  );

  const leftHips = samples.map((p) => p.left.hipX);
  const rightHips = samples.map((p) => p.right.hipX);

  assert.ok(Math.max(...leftHips) > 0.35, "left hip should swing backward");
  assert.ok(Math.min(...leftHips) < -0.35, "left hip should swing forward");
  assert.ok(
    samples.every((p) => Math.abs(p.left.hipX + p.right.hipX) < 1e-6),
    "walking hips should swing symmetrically out of phase"
  );
  assert.ok(
    samples.every((p) => p.left.kneeX >= 0 && p.right.kneeX >= 0),
    "walking knees should never bend backwards"
  );
  assert.ok(
    samples.some((p) => p.left.kneeX > 0.25) && samples.some((p) => p.right.kneeX > 0.25),
    "walking stride should flex each knee during swing"
  );
});

test("waiting_approval and idle music animate seated legs while sleeping stays calm", () => {
  const approvalSamples = Array.from({ length: 20 }, (_, i) =>
    computeLegsPose({
      posture: "seated",
      state: "waiting_approval",
      t: i * 0.1,
      seedOffset: 0,
      reducedMotion: false,
    })
  );
  const approvalSwing =
    Math.max(...approvalSamples.map((p) => p.left.kneeX)) -
    Math.min(...approvalSamples.map((p) => p.left.kneeX));
  assert.ok(approvalSwing > 0.25, `expected excited leg kick on waiting_approval, got ${approvalSwing}`);

  const musicSamples = Array.from({ length: 20 }, (_, i) =>
    computeLegsPose({
      posture: "seated",
      state: "idle",
      idleActivity: "music",
      t: i * 0.1,
      seedOffset: 0,
      reducedMotion: false,
    })
  );
  const musicSwing =
    Math.max(...musicSamples.map((p) => p.left.kneeX)) -
    Math.min(...musicSamples.map((p) => p.left.kneeX));
  assert.ok(musicSwing > 0.1, `expected rhythmic foot bounce on music, got ${musicSwing}`);

  const sleepA = computeLegsPose({
    posture: "seated",
    state: "idle",
    idleActivity: "sleeping",
    t: 0.2,
    seedOffset: 0,
    reducedMotion: false,
  });
  const sleepB = computeLegsPose({
    posture: "seated",
    state: "idle",
    idleActivity: "sleeping",
    t: 2.5,
    seedOffset: 0,
    reducedMotion: false,
  });
  assert.deepEqual(sleepA, sleepB);
});

test("reducedMotion holds a deterministic static pose across time for seated and standing", () => {
  for (const posture of ["seated", "standing", "walking"] as const) {
    const a = computeLegsPose({
      posture,
      state: "waiting_approval",
      idleActivity: "music",
      t: 0.1,
      seedOffset: 0.5,
      reducedMotion: true,
    });
    const b = computeLegsPose({
      posture,
      state: "waiting_approval",
      idleActivity: "music",
      t: 4.9,
      seedOffset: 0.5,
      reducedMotion: true,
    });
    assert.deepEqual(a, b, `reducedMotion should freeze ${posture} leg pose`);
  }
});

test("standing idle activities keep feet grounded without clipping deep below floor", () => {
  for (const idleActivity of ["phone", "coffee", "music", "stretch"] as const) {
    for (let i = 0; i < 16; i += 1) {
      const pose = computeLegsPose({
        posture: "standing",
        state: "idle",
        idleActivity,
        t: i * 0.3,
        seedOffset: 0,
        reducedMotion: false,
      });
      for (const side of ["left", "right"] as const) {
        const pts = computeLegPoints(pose[side], side);
        assert.ok(
          pts.sole[1] >= -0.025 && pts.sole[1] <= 0.12,
          `standing ${idleActivity} ${side} sole out of floor range: y=${pts.sole[1]}`
        );
      }
    }
  }
});
