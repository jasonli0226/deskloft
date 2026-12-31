import assert from "node:assert/strict";
import test from "node:test";
import { ARM_SHOULDER_X, ARM_SHOULDER_Y, ARM_SHOULDER_Z } from "./armPose.ts";
import { LEG_HIP_X, LEG_HIP_Y } from "./legPose.ts";
import {
  TORSO_BOTTOM_Y,
  TORSO_COLLAR_RADIUS,
  TORSO_COLLAR_TUBE,
  TORSO_COLLAR_Y,
  TORSO_DEPTH_RATIO,
  TORSO_HEM_RADIUS,
  TORSO_HEM_TUBE,
  TORSO_HEM_Y,
  TORSO_TOP_Y,
  sampleTorsoProfile,
  torsoRadiusAtY,
  torsoSurfaceXAt,
} from "./torsoGeometry.ts";

test("torso profile is closed, monotonic in Y, and stays within chair and desk bounds", () => {
  const profile = sampleTorsoProfile();
  assert.ok(profile.length >= 24, "profile should be smoothly sampled for clearcoat shading");
  assert.equal(profile[0][0], 0, "bottom pole should close cleanly at radius 0");
  assert.equal(profile[0][1], TORSO_BOTTOM_Y);
  assert.equal(profile[profile.length - 1][0], 0, "top pole should close cleanly at radius 0");
  assert.equal(profile[profile.length - 1][1], TORSO_TOP_Y);

  assert.ok(TORSO_BOTTOM_Y >= 0.4, "pelvis base must not sink below chair/pouf seat top (0.40)");
  assert.ok(TORSO_TOP_Y >= 0.88, "neck cap must tuck inside head bottom (0.857)");

  let maxR = 0;
  for (let i = 1; i < profile.length; i += 1) {
    const [r, y] = profile[i];
    assert.ok(y > profile[i - 1][1], "profile Y coordinates must strictly increase");
    assert.ok(r >= 0, "profile radii must be non-negative");
    if (r > maxR) maxR = r;
  }

  // Chair armrests inner face is at |x| = 0.2425; chair backrest front is z = -0.2125; desk front is z = +0.23.
  assert.ok(maxR <= 0.23, `max torso width (${maxR}) must clear chair armrests (0.2425)`);
  const maxZ = maxR * TORSO_DEPTH_RATIO;
  assert.ok(
    maxZ <= 0.2,
    `max torso depth (${maxZ}) must clear chair backrest (-0.2125) and desk front (+0.23)`
  );
});

test("upper shoulder contour seats the shoulder spheres cleanly without floating gaps", () => {
  const surfaceX = torsoSurfaceXAt(ARM_SHOULDER_Y, ARM_SHOULDER_Z);
  assert.ok(
    surfaceX >= 0.212 && surfaceX < ARM_SHOULDER_X,
    `shoulder-height torso surface (${surfaceX}) should seat shoulder pivot (${ARM_SHOULDER_X}) snugly`
  );

  // Upper shoulder shelf at y=0.80 stays fuller than the old stretched-sphere egg (0.186).
  const upperShelf = torsoRadiusAtY(0.8);
  assert.ok(
    upperShelf >= 0.194,
    `upper shoulder shelf at y=0.80 (${upperShelf}) should support the top of the shoulder sphere`
  );
});

test("lower pelvis embeds hips while leaving seated thighs visibly clear", () => {
  const hipRadius = torsoRadiusAtY(LEG_HIP_Y);
  assert.ok(
    hipRadius > LEG_HIP_X + 0.025,
    `pelvis radius at hip height (${hipRadius}) must embed hip joints (${LEG_HIP_X})`
  );

  const hipHalfDepth = hipRadius * TORSO_DEPTH_RATIO;
  const frontZAtHip = hipHalfDepth * Math.sqrt(Math.max(0, 1 - (LEG_HIP_X / hipRadius) ** 2));
  assert.ok(
    frontZAtHip <= 0.115,
    `lower pelvis front Z at hip X (${frontZAtHip}) must not swallow forward thighs`
  );
});

test("white collar ring sits flush at the head-torso junction", () => {
  assert.ok(TORSO_COLLAR_Y >= 0.845 && TORSO_COLLAR_Y <= 0.865);
  const surfaceR = torsoRadiusAtY(TORSO_COLLAR_Y);
  assert.ok(
    Math.abs(TORSO_COLLAR_RADIUS - surfaceR) <= 0.008,
    `collar radius (${TORSO_COLLAR_RADIUS}) should hug torso neckline (${surfaceR})`
  );
  // Collar top edge should tuck right up to the underside of the head (~0.873).
  const collarTop = TORSO_COLLAR_Y + TORSO_COLLAR_TUBE;
  assert.ok(
    collarTop >= 0.865 && collarTop <= 0.885,
    `collar top (${collarTop}) should tuck cleanly under the head junction`
  );
});

test("subtle hem rim hugs the lower torso and clears seated thighs", () => {
  const seatedThighTop = LEG_HIP_Y + 0.061;
  assert.ok(
    TORSO_HEM_Y - TORSO_HEM_TUBE > seatedThighTop,
    `hem rim bottom (${TORSO_HEM_Y - TORSO_HEM_TUBE}) must clear seated thighs (${seatedThighTop})`
  );
  const surfaceR = torsoRadiusAtY(TORSO_HEM_Y);
  assert.ok(
    Math.abs(TORSO_HEM_RADIUS - surfaceR) <= 0.005,
    `hem radius (${TORSO_HEM_RADIUS}) should hug torso surface (${surfaceR})`
  );
});
