import * as THREE from 'three';
import { enuToWorld, curvatureDrop, VIEW_BEARING } from './location.js';
import { atmosphereGLSL } from './atmosphere.js';
import { layoutGLSL, layoutUniforms, TRAIL } from './forest/layout.js';

/**
 * The real landscape around the viewpoint (built by `npm run build:terrain`),
 * as a polar mesh centered on the person: rings of points spaced closer near
 * the middle, so detail is spent where the eye can see it.
 *
 * Lighting, haze and valley fog are done in its own shader so the distant
 * land behaves like real air and light at that scale.
 *
 * The returned mesh carries helpers in `userData`:
 *   heightAt(x, z)  ground height (world y) at a world position
 *   fieldAt(x, z)   0..1 likelihood of open field there
 *   trailDir        unit world vector along the trail (follows the contour)
 */
export async function loadTerrain(atm) {
  const [meta, buffer] = await Promise.all([
    fetch('/terrain/terrain.json').then((r) => r.json()),
    fetch('/terrain/terrain.bin').then((r) => r.arrayBuffer()),
  ]);
  const { rays, rings, rMin, rMax } = meta;
  const count = rays * rings;
  const heights = new Float32Array(buffer, 0, count);
  const field = new Uint8Array(buffer, count * 4, count);
  const sun = new Uint8Array(buffer, count * 5, count);
  const sky = new Uint8Array(buffer, count * 6, count);
  const logRatio = Math.log(rMax / rMin);
  const ringRadius = (j) => rMin * Math.exp((logRatio * j) / (rings - 1));

  // ---- lookups (world x/z → polar grid, bilinear)
  const rad = (VIEW_BEARING * Math.PI) / 180;
  const sB = Math.sin(rad), cB = Math.cos(rad);
  function sample(arr, x, z, scale, centerValue) {
    const fwd = z, right = -x;
    const e = fwd * sB + right * cB;
    const n = fwd * cB - right * sB;
    const r = Math.hypot(e, n);
    let k = ((Math.atan2(e, n) / (2 * Math.PI)) * rays + rays) % rays;
    const k0 = Math.floor(k), k1 = (k0 + 1) % rays, fk = k - k0;
    const ring = (j) => (arr[j * rays + k0] * (1 - fk) + arr[j * rays + k1] * fk) * scale;
    if (r <= rMin) return centerValue + (ring(0) - centerValue) * (r / rMin);
    const j = Math.min(rings - 1.001, (Math.log(r / rMin) / logRatio) * (rings - 1));
    const j0 = Math.floor(j), fj = j - j0;
    return ring(j0) * (1 - fj) + ring(j0 + 1) * fj;
  }
  const heightAt = (x, z) => sample(heights, x, z, 1, 0) - curvatureDrop(Math.hypot(x, z));
  const fieldAt = (x, z) => sample(field, x, z, 1 / 255, 0);

  // Trail follows the contour of the slope at the viewpoint.
  const gx = heightAt(6, 0) - heightAt(-6, 0);
  const gz = heightAt(0, 6) - heightAt(0, -6);
  const trailDir = new THREE.Vector3(-gz, 0, gx).normalize();

  // ---- geometry: rings + a center vertex where the person stands
  const total = count + 1;
  const positions = new Float32Array(total * 3);
  for (let j = 0; j < rings; j++) {
    const r = ringRadius(j);
    const drop = curvatureDrop(r);
    for (let k = 0; k < rays; k++) {
      const b = (k / rays) * 2 * Math.PI;
      const { x, z } = enuToWorld(r * Math.sin(b), r * Math.cos(b));
      const i = j * rays + k;
      positions[i * 3] = x;
      positions[i * 3 + 1] = heights[i] - drop;
      positions[i * 3 + 2] = z;
    }
  }
  const center = count; // at the origin, ground height 0
  const withCenter = (arr, v) => {
    const out = new Uint8Array(total);
    out.set(arr);
    out[center] = v;
    return out;
  };

  const indices = new Uint32Array((rings - 1) * rays * 6 + rays * 3);
  let p = 0;
  for (let j = 0; j < rings - 1; j++) {
    for (let k = 0; k < rays; k++) {
      const a = j * rays + k;
      const b = j * rays + ((k + 1) % rays);
      indices.set([a, a + rays, b, b, a + rays, b + rays], p);
      p += 6;
    }
  }
  for (let k = 0; k < rays; k++) {
    indices.set([center, k, (k + 1) % rays], p); // same winding as the rings
    p += 3;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aField', new THREE.BufferAttribute(withCenter(field, 0), 1, true));
  geometry.setAttribute('aSun', new THREE.BufferAttribute(withCenter(sun, 255), 1, true));
  geometry.setAttribute('aSky', new THREE.BufferAttribute(withCenter(sky, 255), 1, true));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  // The compass ray order mirrors into world space, which can flip the
  // triangle winding. If faces point down, reverse every triangle so they
  // face the sky (and aren't culled as back faces).
  const nrm = geometry.attributes.normal;
  let up = 0;
  for (let i = 0; i < nrm.count; i += 97) up += nrm.getY(i);
  if (up < 0) {
    for (let i = 0; i < indices.length; i += 3) {
      const t = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = t;
    }
    geometry.index.needsUpdate = true;
    geometry.computeVertexNormals();
  }
  geometry.computeBoundingSphere();

  const material = new THREE.ShaderMaterial({
    uniforms: { ...atm, ...layoutUniforms(trailDir), uTrailHalfWidth: { value: TRAIL.halfWidth } },
    vertexShader,
    fragmentShader,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'terrain';
  mesh.frustumCulled = false;
  Object.assign(mesh.userData, { heightAt, fieldAt, trailDir, attribution: meta.attribution });
  return mesh;
}

const vertexShader = /* glsl */ `
  attribute float aField;
  attribute float aSun;
  attribute float aSky;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying float vField;
  varying float vSun;
  varying float vSky;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vField = aField;
    vSun = aSun;
    vSky = aSky;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const fragmentShader = /* glsl */ `
  ${atmosphereGLSL}
  ${layoutGLSL}
  uniform float uTrailHalfWidth;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying float vField;
  varying float vSun;
  varying float vSky;

  float tNoise(vec2 p) { return atmNoise(p); }
  float tFbm(vec2 p) { return atmFbm(p); }

  void main() {
    vec3 n = normalize(vNormal);
    vec2 p = vWorld.xz;

    // ---- distant landscape: canopy seen from above
    // Late-summer forest: deep greens with patchy variation between stands,
    // a hint of early yellowing. Fields: mostly green crops and hay, the odd
    // mown golden one.
    float stand = tFbm(p / 180.0);
    vec3 forest = mix(vec3(0.020, 0.038, 0.014), vec3(0.040, 0.055, 0.018), stand);
    forest = mix(forest, vec3(0.055, 0.055, 0.020), smoothstep(0.62, 0.8, tFbm(p / 400.0 + 7.0)) * 0.5);
    float fieldKind = tNoise(p / 140.0);
    vec3 meadow = mix(vec3(0.045, 0.075, 0.022), vec3(0.065, 0.09, 0.03), tFbm(p / 40.0));
    meadow = mix(meadow, vec3(0.11, 0.095, 0.04), smoothstep(0.68, 0.75, fieldKind));
    float fieldMask = smoothstep(0.35, 0.75, vField + (tNoise(p / 90.0) - 0.5) * 0.3);
    vec3 albedo = mix(forest, meadow, fieldMask);

    // Tree crowns: bumpy canopy texture, faded out with distance before it
    // would shimmer.
    float crownScale = 7.0;
    float crowns = tFbm(p / crownScale);
    float crownFade = 1.0 - smoothstep(0.5, 1.5, (fwidth(p.x) + fwidth(p.y)) / crownScale);
    albedo *= mix(1.0, 0.55 + 0.9 * crowns, crownFade * (1.0 - fieldMask));
    float canopyShade = 1.0; // how much direct sun reaches this ground

    // ---- near the person: real trees stand here, so this is the ground
    // beneath them — leaf litter in deep shade — plus the trail and the gap.
    float trees = treeRegion(p) * (1.0 - fieldMask);
    vec3 litter = mix(vec3(0.075, 0.055, 0.032), vec3(0.05, 0.06, 0.028), tFbm(p / 3.0));
    litter *= 0.75 + 0.5 * tNoise(p * 2.5);
    // Close up: individual fallen leaves, twigs and moss, faded out with
    // distance before they'd shimmer.
    float fine = (fwidth(p.x) + fwidth(p.y));
    float closeUp = 1.0 - smoothstep(0.02, 0.08, fine);
    float leavesFine = tNoise(p * 14.0) * 0.6 + tNoise(p * 31.0) * 0.4;
    vec3 fineCol = mix(vec3(0.06, 0.04, 0.022), vec3(0.11, 0.075, 0.035), leavesFine);
    fineCol = mix(fineCol, vec3(0.035, 0.055, 0.02), smoothstep(0.7, 0.8, tNoise(p * 5.0 + 9.0)) * 0.7); // moss
    litter = mix(litter, fineCol, closeUp * 0.8);
    albedo = mix(albedo, litter, trees);
    // dappled light through the canopy (the low morning sun also slants in
    // under the crowns, so the floor isn't uniformly dark)
    float flecks = smoothstep(0.6, 0.72, tFbm(p / 1.6 + 3.0));
    canopyShade = mix(canopyShade, 0.18 + 0.6 * flecks, trees);

    // The gap: open to the sky, rough late-summer growth — weeds, grass gone
    // to seed, bare patches, shadows of the scrub.
    float gap = gapMask(p, 0.08);
    vec3 growth = mix(vec3(0.03, 0.045, 0.014), vec3(0.07, 0.07, 0.03), tFbm(p / 0.9));
    growth = mix(growth, vec3(0.05, 0.038, 0.022), smoothstep(0.55, 0.7, tFbm(p / 2.5 + 11.0)));
    growth *= 0.6 + 0.6 * tNoise(p * 3.0);
    albedo = mix(albedo, growth, gap);
    canopyShade = mix(canopyShade, 1.0, gap);

    // The trail: worn dirt along the contour.
    float along = abs(dot(p, uTrailDir));
    float tread = (1.0 - smoothstep(uTrailHalfWidth - 0.15, uTrailHalfWidth + 0.25,
                    trailDist(p) + (tNoise(p * 1.7) - 0.5) * 0.35))
                * (1.0 - smoothstep(150.0, 200.0, along));
    vec3 dirt = mix(vec3(0.075, 0.055, 0.035), vec3(0.06, 0.045, 0.03), tNoise(p * 6.0));
    albedo = mix(albedo, dirt, tread);

    // ---- light
    float ndl = max(dot(n, uSunDir), 0.0);
    float wrap = max((dot(n, uSunDir) + 0.25) / 1.25, 0.0); // canopy scatters light
    float openGround = max(fieldMask, max(trees, gap));
    float direct = mix(wrap, ndl, openGround) * vSun * canopyShade;
    float ambient = (0.25 + 0.75 * vSky) * mix(1.0, 0.65, trees * (1.0 - gap));
    vec3 col = albedo * (uSunColor * direct + uSkyLight * ambient * (0.6 + 0.4 * n.y));

    gl_FragColor = vec4(applyAtmosphere(col, vWorld), 1.0);
  }
`;
