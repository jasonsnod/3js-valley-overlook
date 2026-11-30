import * as THREE from 'three';

/**
 * The air: shared by the sky, the terrain and the trees, so everything at a
 * given distance hazes and fogs identically and distant ridges melt into the
 * horizon with exactly the sky's color.
 *
 * One shared uniforms object (see `atmosphereUniforms`) drives every
 * material, so changing a value — or fading `uLevel` to black — affects all
 * of them at once. All colors linear HDR.
 */
export const ATMOSPHERE = {
  zenith: new THREE.Color(0.09, 0.22, 0.58),
  horizon: new THREE.Color(0.52, 0.62, 0.76), // bluish haze: distant ridges layer in blues
  sunGlow: new THREE.Color(1.0, 0.8, 0.56), // haze lit up around the low sun
  sunColor: new THREE.Color(1.0, 0.82, 0.62).multiplyScalar(3.2), // direct light, warm (low sun)
  skyLight: new THREE.Color(0.38, 0.48, 0.66).multiplyScalar(0.9), // fill from the open sky
  hazeDistance: 11000, // meters for haze to reach ~63%
  // Valley fog: dense below `fogTop` (meters, relative to the viewpoint's
  // ground), thinning quickly above it over `fogFalloff` meters. The top
  // undulates across the landscape by up to ±fogTopVariation.
  fogTop: -88,
  fogFalloff: 6,
  fogTopVariation: 10,
  fogDensity: 1 / 70, // per meter inside the fog
  fogColor: new THREE.Color(0.86, 0.87, 0.88),
};

/** GLSL: uniforms, the haze color function, and `applyAtmosphere`. */
export const atmosphereGLSL = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uSunGlow;
  uniform vec3 uSunColor;
  uniform vec3 uSkyLight;
  uniform float uHazeDistance;
  uniform float uFogTop;
  uniform float uFogTopVariation;
  uniform float uFogFalloff;
  uniform float uFogDensity;
  uniform vec3 uFogColor;
  uniform float uLevel; // 0 = darkness, 1 = full daylight

  // Color of the air looking along rd (near the horizon).
  vec3 hazeColor(vec3 rd) {
    float s = max(dot(rd, uSunDir), 0.0);
    vec3 c = uHorizon;
    c = mix(c, uSunGlow, pow(s, 16.0) * 0.5);   // broad warm brightening
    c += uSunGlow * pow(s, 200.0) * 0.8;         // tight glow around the disk
    return c;
  }

  float atmHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float atmNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(atmHash(i), atmHash(i + vec2(1, 0)), f.x),
               mix(atmHash(i + vec2(0, 1)), atmHash(i + vec2(1, 1)), f.x), f.y);
  }
  float atmFbm(vec2 p) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { s += a * atmNoise(p); p *= 2.07; a *= 0.5; }
    return s;
  }

  // Optical depth of the valley fog along a ray (exponential height fog,
  // integrated analytically).
  float fogDepth(vec3 ro, vec3 rd, float dist, float top) {
    float b = 1.0 / uFogFalloff;
    float start = uFogDensity * exp(-b * (ro.y - top));
    if (abs(rd.y) < 1e-4) return start * dist;
    return start * (1.0 - exp(-b * rd.y * dist)) / (b * rd.y);
  }

  // Haze + valley fog between the camera and a surface point, then the
  // overall light level.
  vec3 applyAtmosphere(vec3 col, vec3 world) {
    vec3 toCam = cameraPosition - world;
    float dist = length(toCam);
    vec3 rd = -toCam / max(dist, 1e-4);

    float haze = 1.0 - exp(-dist / uHazeDistance);
    // The fog top rises and dips across the landscape.
    float top = uFogTop + (atmFbm(world.xz / 700.0) - 0.5) * 2.0 * uFogTopVariation;
    float fog = 1.0 - exp(-fogDepth(cameraPosition, rd, dist, top));

    // Fog is lit by the low sun: brighter looking toward it.
    float s = max(dot(rd, uSunDir), 0.0);
    vec3 fc = uFogColor * (0.9 + 0.8 * pow(s, 4.0)) + uSunGlow * pow(s, 20.0) * 0.6;
    col = mix(col, hazeColor(rd), haze);
    col = mix(col, fc, fog);
    return col * uLevel;
  }
`;

export function atmosphereUniforms(sunDir) {
  const a = ATMOSPHERE;
  return {
    uSunDir: { value: sunDir.clone() },
    uZenith: { value: a.zenith },
    uHorizon: { value: a.horizon },
    uSunGlow: { value: a.sunGlow },
    uSunColor: { value: a.sunColor },
    uSkyLight: { value: a.skyLight },
    uHazeDistance: { value: a.hazeDistance },
    uFogTop: { value: a.fogTop },
    uFogTopVariation: { value: a.fogTopVariation },
    uFogFalloff: { value: a.fogFalloff },
    uFogDensity: { value: a.fogDensity },
    uFogColor: { value: a.fogColor },
    uLevel: { value: 1 },
  };
}

/**
 * Gives a built-in three.js material (e.g. MeshStandardMaterial, incl.
 * instanced) the same haze/fog as the terrain. `extra(shader)` can make
 * further shader edits.
 */
export function addAtmosphere(material, atm, extra) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, atm);
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'varying vec3 vAtmWorld;\nvoid main() {')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 atmWorld = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          atmWorld = instanceMatrix * atmWorld;
        #endif
        vAtmWorld = (modelMatrix * atmWorld).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${atmosphereGLSL}\nvarying vec3 vAtmWorld;\nvoid main() {`)
      .replace(
        '#include <fog_fragment>',
        '#include <fog_fragment>\n  gl_FragColor.rgb = applyAtmosphere(gl_FragColor.rgb, vAtmWorld);',
      );
    extra?.(shader);
  };
}
