import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { seededRandom } from './textures.js';

/**
 * Procedural broadleaf trees in the style of a mature southern-Ohio mixed
 * hardwood forest (oak, hickory, maple, tulip poplar): tall straight boles,
 * crowns starting high because they grew competing for light.
 *
 * makeTree(seed, lod) → { bark, leaves, height }
 *   lod 0 — full detail (twigs, ~150 leaf clumps), for trees near the person
 *   lod 1 — light (main branches, ~25 large clumps), for trees further out
 * Units: meters, base of trunk at the origin.
 */
export function makeTree(seed, lod) {
  const R = seededRandom(seed);
  const between = (a, b) => a + (b - a) * R();

  const height = between(19, 27);
  const baseRadius = between(0.2, 0.34);
  // Distant trees carry foliage lower: seen from above and far off, bare
  // lower trunks would otherwise line up like a fence.
  const crownBase = height * between(0.42, 0.54) * (lod ? 0.6 : 1);
  const crownRadius = between(3.6, 5.6);
  const crownCenter = new THREE.Vector3(0, (crownBase + height) / 2, 0);

  const bark = [];
  const clumps = []; // { pos, size }

  // ---- trunk: slightly leaning and wandering
  const trunkSegs = lod ? 4 : 10;
  const trunkPts = [];
  const trunkRadii = [];
  let p = new THREE.Vector3(0, -0.6, 0); // sunk into the slope a little
  let d = new THREE.Vector3(between(-0.06, 0.06), 1, between(-0.06, 0.06)).normalize();
  for (let i = 0; i <= trunkSegs; i++) {
    const f = i / trunkSegs;
    trunkPts.push(p.clone());
    trunkRadii.push(baseRadius * (1 - 0.88 * f) * (i === 0 ? 1.25 : 1)); // root flare
    p.addScaledVector(d, (height + 0.6) / trunkSegs);
    d.x += between(-0.04, 0.04);
    d.z += between(-0.04, 0.04);
    d.normalize();
  }
  bark.push(tube(trunkPts, trunkRadii, lod ? 5 : 10, 1 / 2.2));

  const trunkAt = (h) => {
    const f = THREE.MathUtils.clamp((h + 0.6) / (height + 0.6), 0, 1) * trunkSegs;
    const i = Math.min(trunkSegs - 1, Math.floor(f));
    return {
      pos: trunkPts[i].clone().lerp(trunkPts[i + 1], f - i),
      radius: THREE.MathUtils.lerp(trunkRadii[i], trunkRadii[i + 1], f - i),
    };
  };

  // ---- main branches
  const branchCount = 7 + Math.floor(R() * 5);
  for (let b = 0; b < branchCount; b++) {
    const f = (b + R() * 0.8) / branchCount; // 0 low in the crown → 1 top
    const h = crownBase + (height * 0.94 - crownBase) * f;
    const { pos: base, radius: trunkR } = trunkAt(h);
    const az = b * 2.39996 + between(-0.35, 0.35); // golden-angle spiral
    const pitch = THREE.MathUtils.degToRad(THREE.MathUtils.lerp(22, 62, f) + between(-8, 8));
    let dir = new THREE.Vector3(Math.cos(pitch) * Math.cos(az), Math.sin(pitch), Math.cos(pitch) * Math.sin(az));
    const length = (crownRadius * (1 - 0.5 * f) * between(0.85, 1.15)) / Math.max(Math.cos(pitch), 0.55);

    const segs = lod ? 2 : 5;
    const pts = [base.clone()];
    const radii = [trunkR * 0.55];
    let q = base.clone();
    for (let i = 1; i <= segs; i++) {
      q = q.clone().addScaledVector(dir, length / segs);
      dir = dir.clone().add(new THREE.Vector3(between(-0.12, 0.12), 0.07, between(-0.12, 0.12))).normalize();
      pts.push(q);
      radii.push(THREE.MathUtils.lerp(trunkR * 0.55, 0.025, i / segs));
    }
    bark.push(tube(pts, radii, lod ? 4 : 6, 1 / 1.5));
    const along = (t) => {
      const x = t * segs;
      const i = Math.min(segs - 1, Math.floor(x));
      return pts[i].clone().lerp(pts[i + 1], x - i);
    };

    if (lod) {
      clumps.push({ pos: along(1), size: between(3.6, 4.6) });
      clumps.push({ pos: along(0.75), size: between(3.2, 4.0) });
      clumps.push({ pos: along(0.5), size: between(2.8, 3.6) });
      continue;
    }

    clumps.push({ pos: along(1), size: between(1.8, 2.4) });
    clumps.push({ pos: along(0.8), size: between(1.6, 2.2) });
    clumps.push({ pos: along(0.6), size: between(1.4, 2.0) });

    // twigs (secondary branches), each ending in foliage
    const twigs = 4 + Math.floor(R() * 4);
    for (let t = 0; t < twigs; t++) {
      const s = between(0.35, 0.95);
      const start = along(s);
      const parentDir = along(Math.min(1, s + 0.05)).sub(along(Math.max(0, s - 0.05))).normalize();
      const side = new THREE.Vector3(between(-1, 1), between(-0.2, 0.8), between(-1, 1)).normalize();
      const tdir = parentDir.clone().lerp(side, between(0.4, 0.7)).normalize();
      const tlen = length * between(0.3, 0.5);
      const end = start.clone().addScaledVector(tdir, tlen);
      const mid = start.clone().lerp(end, 0.5).add(new THREE.Vector3(0, tlen * 0.08, 0));
      bark.push(tube([start, mid, end], [0.035, 0.022, 0.01], 4, 1));
      clumps.push({ pos: end, size: between(1.6, 2.2) });
      clumps.push({ pos: mid, size: between(1.4, 1.9) });
      clumps.push({ pos: start.clone().lerp(end, 0.8), size: between(1.3, 1.8) });
    }
  }

  // foliage around the leader at the top
  const top = trunkAt(height).pos;
  for (let i = 0; i < (lod ? 2 : 5); i++) {
    clumps.push({
      pos: top.clone().add(new THREE.Vector3(between(-1.2, 1.2), between(-1.5, 0.5), between(-1.2, 1.2))),
      size: lod ? between(3.0, 3.8) : between(1.6, 2.2),
    });
  }

  return {
    bark: mergeGeometries(bark),
    leaves: leafCards(clumps, crownCenter, R, lod ? 2 : 3),
    height,
  };
}

/**
 * Understory: the shrubs and saplings (spicebush, pawpaw, young maples)
 * that fill the lower layer of an eastern hardwood forest and hide most of
 * the bare trunks. Units: meters, base at the origin.
 *   kind 'shrub'   — many stems, 1–2.5 m, foliage all the way down
 *   kind 'sapling' — one thin stem, 3–6 m, small crown
 *   lod 1 — one card per clump instead of two (for distant understory)
 */
export function makeBush(seed, kind, lod = 0) {
  const R = seededRandom(seed);
  const between = (a, b) => a + (b - a) * R();
  const bark = [];
  const clumps = [];
  const center = new THREE.Vector3(0, kind === 'shrub' ? 0.9 : 3.5, 0);

  if (kind === 'shrub') {
    const stems = 4 + Math.floor(R() * 3);
    for (let i = 0; i < stems; i++) {
      const a = R() * Math.PI * 2;
      const lean = between(0.15, 0.45);
      const h = between(1.2, 2.4);
      const top = new THREE.Vector3(Math.cos(a) * lean * h, h, Math.sin(a) * lean * h);
      const mid = top.clone().multiplyScalar(0.5).add(new THREE.Vector3(0, 0.1, 0));
      bark.push(tube([new THREE.Vector3(0, -0.2, 0), mid, top], [0.025, 0.018, 0.008], 4, 1));
      clumps.push({ pos: top, size: between(0.9, 1.3) });
      clumps.push({ pos: mid.clone().lerp(top, 0.3), size: between(0.8, 1.2) });
      clumps.push({ pos: mid.clone().multiplyScalar(0.6), size: between(0.7, 1.0) });
    }
  } else {
    const h = between(3.2, 6);
    const top = new THREE.Vector3(between(-0.3, 0.3), h, between(-0.3, 0.3));
    bark.push(tube([new THREE.Vector3(0, -0.2, 0), top.clone().multiplyScalar(0.5), top], [0.045, 0.03, 0.012], 5, 1));
    center.set(top.x, h * 0.75, top.z);
    for (let i = 0; i < 9; i++) {
      clumps.push({
        pos: new THREE.Vector3(top.x + between(-1, 1), h * between(0.5, 1.0), top.z + between(-1, 1)),
        size: between(1.0, 1.5),
      });
    }
  }
  return { bark: mergeGeometries(bark), leaves: leafCards(clumps, center, R, lod ? 1 : 2) };
}

/** A tapered tube along a polyline (bark). UVs wrap around and run along. */
function tube(points, radii, sides, vPerMeter) {
  const pos = [], nrm = [], uv = [], idx = [];
  const helper = new THREE.Vector3();
  let v = 0;
  for (let i = 0; i < points.length; i++) {
    const t = (i < points.length - 1 ? points[i + 1].clone().sub(points[i]) : points[i].clone().sub(points[i - 1])).normalize();
    helper.set(0, 1, 0);
    if (Math.abs(t.y) > 0.95) helper.set(1, 0, 0);
    const n = new THREE.Vector3().crossVectors(helper, t).normalize();
    const b = new THREE.Vector3().crossVectors(t, n);
    if (i > 0) v += points[i].distanceTo(points[i - 1]) * vPerMeter;
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const dir = n.clone().multiplyScalar(Math.cos(a)).addScaledVector(b, Math.sin(a));
      pos.push(...points[i].clone().addScaledVector(dir, radii[i]).toArray());
      nrm.push(dir.x, dir.y, dir.z);
      uv.push(s / sides, v);
    }
  }
  const ring = sides + 1;
  for (let i = 0; i < points.length - 1; i++) {
    for (let s = 0; s < sides; s++) {
      const a = i * ring + s, b = a + ring;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/**
 * Crossed quads for each foliage clump. Normals point outward from the
 * crown's center (not along each card), which shades the whole crown like
 * one soft volume instead of a pile of flat cards.
 */
function leafCards(clumps, crownCenter, R, cardsPerClump) {
  const pos = [], nrm = [], uv = [], idx = [];
  const corner = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const { pos: c, size } of clumps) {
    const outward = c.clone().sub(crownCenter);
    outward.y = outward.y * 0.6 + 0.4 * outward.length(); // bias upward: lit from the sky
    outward.normalize();
    for (let k = 0; k < cardsPerClump; k++) {
      // random orientation for each card
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(R() * Math.PI, R() * Math.PI, R() * Math.PI));
      const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(q).multiplyScalar(size / 2);
      const ay = new THREE.Vector3(0, 1, 0).applyQuaternion(q).multiplyScalar(size / 2);
      const base = pos.length / 3;
      for (const [u, w] of corner) {
        const v = c.clone().addScaledVector(ax, u).addScaledVector(ay, w);
        pos.push(v.x, v.y, v.z);
        nrm.push(outward.x, outward.y, outward.z);
        uv.push((u + 1) / 2, (w + 1) / 2);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
