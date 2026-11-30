/**
 * Where things are around the person: the trail, the gap in the trees they
 * look out through, and how far out real 3D trees stand. Used both to place
 * trees (JS) and to paint the ground (GLSL), so the two always agree.
 *
 * World space: person at the origin facing +Z; their right is -X.
 * "Side angle" is degrees from straight ahead, positive to the person's right.
 */

/** The opening in the trees, on the downhill side of the trail. */
export const GAP = {
  near: 1.8, // meters from the person where it starts
  far: 72, // beyond this the slope has dropped well below eye level
  left: -24, // degrees
  right: 44, // reaches past the sun (≈ +23°) so morning light hits the face
};

export const TRAIL = {
  halfWidth: 0.55, // the worn dirt tread
  clearHalfWidth: 2.4, // no tree trunks this close to the tread
  length: 200, // straight-ish run either side of the person
};

export const FOREST = {
  understoryRadius: 150, // shrubs and saplings inside this
  detailRadius: 70, // full-detail trees inside this
  allAroundRadius: 140, // simpler trees in every direction out to here
  frontRadius: 320, // ...and out to here within FRONT_ANGLE of the view
  frontAngle: 110,
};

export const sideAngle = (x, z) => (Math.atan2(-x, z) * 180) / Math.PI;

export function inGap(x, z, jitterDeg = 0, jitterDist = 0) {
  const d = Math.hypot(x, z);
  if (d < GAP.near || d > GAP.far + jitterDist) return false;
  const a = sideAngle(x, z);
  return a > GAP.left - jitterDeg && a < GAP.right + jitterDeg;
}

/** Perpendicular distance from the trail centerline; `dir` = {x, z} unit. */
export const trailDistance = (x, z, dir) => Math.abs(x * dir.z - z * dir.x);

/** Do real 3D trees stand here (vs. the terrain's painted canopy)? */
export function hasTrees(x, z) {
  const d = Math.hypot(x, z);
  if (d < FOREST.allAroundRadius) return true;
  return d < FOREST.frontRadius && Math.abs(sideAngle(x, z)) < FOREST.frontAngle;
}

/** The same rules in GLSL (uniform values filled from the constants above). */
export const layoutGLSL = /* glsl */ `
  uniform vec2 uTrailDir;
  uniform vec4 uGap;       // near, far, left(rad), right(rad)
  uniform vec4 uForest;    // detailRadius, allAroundRadius, frontRadius, frontAngle(rad)

  float sideAngleOf(vec2 p) { return atan(-p.x, p.y); }

  float gapMask(vec2 p, float soft) {
    float d = length(p);
    float a = sideAngleOf(p);
    float inA = smoothstep(uGap.z - soft, uGap.z + soft, a) * (1.0 - smoothstep(uGap.w - soft, uGap.w + soft, a));
    float inD = smoothstep(uGap.x - 0.5, uGap.x + 0.5, d) * (1.0 - smoothstep(uGap.y - 6.0, uGap.y + 6.0, d));
    return inA * inD;
  }

  float trailDist(vec2 p) { return abs(p.x * uTrailDir.y - p.y * uTrailDir.x); }

  float treeRegion(vec2 p) {
    float d = length(p);
    float all = 1.0 - smoothstep(uForest.y - 20.0, uForest.y, d);
    float front = (1.0 - smoothstep(uForest.z - 40.0, uForest.z, d))
                * (1.0 - smoothstep(uForest.w - 0.15, uForest.w, abs(sideAngleOf(p))));
    return max(all, front);
  }
`;

export function layoutUniforms(trailDir) {
  const r = Math.PI / 180;
  return {
    uTrailDir: { value: { x: trailDir.x, y: trailDir.z } },
    uGap: { value: { x: GAP.near, y: GAP.far, z: GAP.left * r, w: GAP.right * r } },
    uForest: {
      value: { x: FOREST.detailRadius, y: FOREST.allAroundRadius, z: FOREST.frontRadius, w: FOREST.frontAngle * r },
    },
  };
}
