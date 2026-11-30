import * as THREE from 'three';
import { makeTree, makeBush } from './treeGen.js';
import { createLeafTexture, createBarkTexture, seededRandom } from './textures.js';
import { addAtmosphere } from '../atmosphere.js';
import { FOREST, TRAIL, hasTrees, inGap, trailDistance } from './layout.js';

const VARIANTS = 4; // distinct tree shapes, each reused many times
const SPACING = 6.5; // meters between trees on average (closed-canopy forest)

/**
 * Real 3D trees around the person, standing on the real terrain. Full
 * detail close by, lighter versions further out; beyond that the terrain's
 * painted canopy takes over. Nothing grows on the trail, in the gap the
 * person looks out through, or on open fields.
 */
export function createForest(terrain, atm) {
  const { heightAt, fieldAt, trailDir } = terrain.userData;
  const rnd = seededRandom(2026);

  const leafMaterial = new THREE.MeshStandardMaterial({
    map: createLeafTexture(),
    alphaTest: 0.45,
    side: THREE.DoubleSide,
    // Fully matte: a glossy sheen on backlit cards read as white blossoms.
    roughness: 1,
    envMapIntensity: 0.6,
  });
  addAtmosphere(leafMaterial, atm, (shader) => {
    // Keep the crown-shaped normals on both faces of each card (by default
    // the back face's normal is flipped, which would darken half the cards).
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''),
    );
    // Sunlight passing through leaves: they glow when you look toward the sun.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `vec3 viewToFrag = normalize(vAtmWorld - cameraPosition);
       float through = pow(max(dot(viewToFrag, uSunDir), 0.0), 6.0);
       // backlit leaves glow a saturated yellow-green, not white
       outgoingLight += diffuseColor.rgb * vec3(0.55, 1.0, 0.2) * uSunColor * through * 0.12;
       #include <opaque_fragment>`,
    );
  });
  leafMaterial.customProgramCacheKey = () => 'forest-leaves-v2';

  // Bark in a forest reads dark: shaded, damp, often mossy.
  const barkMaterial = new THREE.MeshStandardMaterial({
    map: createBarkTexture(),
    color: new THREE.Color(0.55, 0.52, 0.5),
    roughness: 0.95,
  });
  addAtmosphere(barkMaterial, atm);
  barkMaterial.customProgramCacheKey = () => 'forest-bark-v1';

  // ---- choose where trees stand
  const placements = [[], []]; // per LOD: { matrix, color, variant }
  const R = FOREST.frontRadius;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), t = new THREE.Vector3();
  const tilt = new THREE.Euler();
  for (let gx = -R; gx <= R; gx += SPACING) {
    for (let gz = -R; gz <= R; gz += SPACING) {
      const x = gx + (rnd() - 0.5) * SPACING * 0.9;
      const z = gz + (rnd() - 0.5) * SPACING * 0.9;
      const d = Math.hypot(x, z);
      if (d < 3 || !hasTrees(x, z)) continue;
      if (inGap(x, z, (rnd() - 0.5) * 8, (rnd() - 0.5) * 10)) continue;
      const along = Math.abs(x * trailDir.x + z * trailDir.z);
      if (along < TRAIL.length && trailDistance(x, z, trailDir) < TRAIL.clearHalfWidth + rnd() * 1.5) continue;
      if (fieldAt(x, z) > 0.45 + rnd() * 0.2) continue;

      const lod = d < FOREST.detailRadius ? 0 : 1;
      const scale = 0.8 + rnd() * 0.35;
      tilt.set((rnd() - 0.5) * 0.06, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.06);
      q.setFromEuler(tilt);
      s.setScalar(scale);
      t.set(x, heightAt(x, z), z);
      m.compose(t, q, s);

      // Leaf tint per tree: most mid-greens, some darker (oak), a few
      // lighter or just starting to yellow (tulip poplar in late August).
      const r = rnd();
      const color = new THREE.Color();
      if (r < 0.12) color.setRGB(1.12, 1.06, 0.72);
      else if (r < 0.4) color.setRGB(0.8, 0.85, 0.8);
      else color.setRGB(0.95 + rnd() * 0.15, 1.0 + rnd() * 0.1, 0.9 + rnd() * 0.1);

      placements[lod].push({ matrix: m.clone(), color, variant: Math.floor(rnd() * VARIANTS) });
    }
  }

  // ---- build instanced meshes: one per variant × LOD × (bark, leaves)
  const forest = new THREE.Group();
  forest.name = 'forest';
  let total = 0;
  for (let lod = 0; lod < 2; lod++) {
    for (let v = 0; v < VARIANTS; v++) {
      const list = placements[lod].filter((p) => p.variant === v);
      if (!list.length) continue;
      const tree = makeTree(1000 + v, lod);
      const bark = new THREE.InstancedMesh(tree.bark, barkMaterial, list.length);
      const leaves = new THREE.InstancedMesh(tree.leaves, leafMaterial, list.length);
      list.forEach((p, i) => {
        bark.setMatrixAt(i, p.matrix);
        leaves.setMatrixAt(i, p.matrix);
        leaves.setColorAt(i, p.color);
      });
      for (const mesh of [bark, leaves]) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        forest.add(mesh);
      }
      total += list.length;
    }
  }
  // ---- understory: shrubs and saplings filling the lower layer
  const kinds = [
    { kind: 'shrub', seeds: [31, 32, 33] },
    { kind: 'sapling', seeds: [41, 42] },
  ];
  // Dense, full-detail close by; lighter but still continuous wherever trees
  // stand further out, so no bare trunks show between the crowns.
  const bushPlacements = [0, 1].map(() => kinds.map((k) => k.seeds.map(() => [])));
  const U = FOREST.frontRadius, US = 3.6;
  for (let gx = -U; gx <= U; gx += US) {
    for (let gz = -U; gz <= U; gz += US) {
      const x = gx + (rnd() - 0.5) * US;
      const z = gz + (rnd() - 0.5) * US;
      const d = Math.hypot(x, z);
      if (d < 1.5 || !hasTrees(x, z)) continue;
      const lod = d < FOREST.understoryRadius ? 0 : 1;
      if (lod && rnd() < 0.15) continue; // slightly sparser where it's far away
      const along = Math.abs(x * trailDir.x + z * trailDir.z);
      if (along < TRAIL.length && trailDistance(x, z, trailDir) < TRAIL.halfWidth + 0.5 + rnd() * 0.6) continue;
      if (fieldAt(x, z) > 0.45) continue;
      const open = inGap(x, z, 4, 0);
      if (open && rnd() > 0.6) continue; // the gap keeps scattered low growth

      const k = open || rnd() < 0.7 ? 0 : 1;
      const v = Math.floor(rnd() * kinds[k].seeds.length);
      const scale = open ? 0.5 + rnd() * 0.4 : (0.75 + rnd() * 0.6) * (lod ? 1.3 : 1);
      q.setFromEuler(tilt.set(0, rnd() * Math.PI * 2, 0));
      t.set(x, heightAt(x, z), z);
      const color = new THREE.Color(0.9 + rnd() * 0.25, 1.0 + rnd() * 0.15, 0.85 + rnd() * 0.15);
      bushPlacements[lod][k][v].push({ matrix: new THREE.Matrix4().compose(t, q, s.setScalar(scale)), color });
    }
  }
  // Ground cover close to the person: ferns, seedlings and low shrubs
  // growing right up to the trail's edge and covering the steep bank behind.
  const GC = 35, GS = 1.8;
  for (let gx = -GC; gx <= GC; gx += GS) {
    for (let gz = -GC; gz <= GC; gz += GS) {
      const x = gx + (rnd() - 0.5) * GS;
      const z = gz + (rnd() - 0.5) * GS;
      if (Math.hypot(x, z) > GC || Math.hypot(x, z) < 1.2) continue;
      if (trailDistance(x, z, trailDir) < TRAIL.halfWidth + 0.15 + rnd() * 0.4) continue;
      if (inGap(x, z, 4, 0) && rnd() > 0.5) continue;
      const v = Math.floor(rnd() * kinds[0].seeds.length);
      q.setFromEuler(tilt.set(0, rnd() * Math.PI * 2, 0));
      t.set(x, heightAt(x, z), z);
      const color = new THREE.Color(0.85 + rnd() * 0.3, 1.0 + rnd() * 0.2, 0.8 + rnd() * 0.2);
      bushPlacements[0][0][v].push({ matrix: new THREE.Matrix4().compose(t, q, s.setScalar(0.3 + rnd() * 0.3)), color });
    }
  }

  let bushes = 0;
  [0, 1].forEach((lod) => kinds.forEach(({ kind, seeds }, k) => {
    seeds.forEach((seed, v) => {
      const list = bushPlacements[lod][k][v];
      if (!list.length) return;
      const bush = makeBush(seed, kind, lod);
      const bark = new THREE.InstancedMesh(bush.bark, barkMaterial, list.length);
      const leaves = new THREE.InstancedMesh(bush.leaves, leafMaterial, list.length);
      list.forEach((p, i) => {
        bark.setMatrixAt(i, p.matrix);
        leaves.setMatrixAt(i, p.matrix);
        leaves.setColorAt(i, p.color);
      });
      for (const mesh of [bark, leaves]) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        forest.add(mesh);
      }
      bushes += list.length;
    });
  }));

  forest.userData.counts = { near: placements[0].length, far: placements[1].length, total, understory: bushes };
  return forest;
}
