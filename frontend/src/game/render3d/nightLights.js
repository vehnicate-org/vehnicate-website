// Light thrown on the ground at night: headlight beams and the pools under street lamps.
//
// Worked out per pixel in the ground's own shader, so a beam is one smooth cone that fades out
// with distance and towards its edges the way a real headlight does on tarmac (the 2D renderer
// used to build it from dozens of stacked wedges, which showed as hard-edged facets, worse still
// in the pixel-art look). Up to MAX_BEAMS lamps (your two, then the nearest oncoming vehicles)
// and MAX_LAMPS street lamps are lit each frame; the uniforms are shared by every ground material.

import * as THREE from 'three'

export const MAX_BEAMS = 8
export const MAX_LAMPS = 24

// beams: two vec4 each - (x, y, z, strength) and (dirX, dirZ, reach, half-angle), in three's
// world space (z = -north); lamps: (x, y of the ground under the lamp, z, strength)
export const NIGHT = {
  uNLBeam: { value: Array.from({ length: MAX_BEAMS * 2 }, () => new THREE.Vector4()) },
  uNLLamp: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector4()) },
  uNLBeamN: { value: 0 },
  uNLLampN: { value: 0 },
}

const VERT_PARS = 'varying vec3 vNLWorld;'
const VERT_MAIN = 'vNLWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;'

const FRAG_PARS = /* glsl */`
varying vec3 vNLWorld;
uniform vec4 uNLBeam[${MAX_BEAMS * 2}];
uniform vec4 uNLLamp[${MAX_LAMPS}];
uniform int uNLBeamN;
uniform int uNLLampN;
vec3 nightLight(vec3 p) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${MAX_BEAMS}; i++) {
    if (i >= uNLBeamN) break;
    vec4 a = uNLBeam[i * 2];
    vec4 b = uNLBeam[i * 2 + 1];
    vec2 d = p.xz - a.xz;
    float dist = length(d);
    float along = dot(d, b.xy);
    if (along <= 0.0 || dist > b.z) continue;
    // across the beam: full in the middle, a soft shoulder out to the edge of the cone
    float ang = acos(clamp(along / max(dist, 1e-3), -1.0, 1.0));
    float cone = 1.0 - smoothstep(b.w * 0.35, b.w, ang);
    // along it: bright a few metres out, falling off smoothly to nothing at its reach
    float fall = (1.0 - smoothstep(b.z * 0.25, b.z, dist)) * smoothstep(0.4, 3.0, dist);
    // only the surface the vehicle is on (not a deck overhead, or the road under a flyover)
    float level = 1.0 - smoothstep(1.2, 2.6, abs(p.y - a.y));
    sum += vec3(1.0, 0.9, 0.72) * a.w * cone * fall * level;
  }
  for (int j = 0; j < ${MAX_LAMPS}; j++) {
    if (j >= uNLLampN) break;
    vec4 l = uNLLamp[j];
    float r = length(p.xz - l.xz) / 12.0;
    float level = 1.0 - smoothstep(1.5, 3.0, abs(l.y - p.y));
    float f = max(0.0, 1.0 - r);
    sum += vec3(1.0, 0.74, 0.44) * l.w * f * f * level;
  }
  return sum;
}
`
const FRAG_APPLY = 'reflectedLight.directDiffuse += diffuseColor.rgb * nightLight(vNLWorld);'

// Adds the night light to a MeshStandardMaterial (keeping any onBeforeCompile it has).
export function addNightLight(material) {
  const inner = material.onBeforeCompile
  const innerKey = material.customProgramCacheKey ? material.customProgramCacheKey() : ''
  material.onBeforeCompile = (shader, renderer) => {
    if (inner) inner.call(material, shader, renderer)
    Object.assign(shader.uniforms, NIGHT)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERT_MAIN}`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('#include <aomap_fragment>', `${FRAG_APPLY}\n#include <aomap_fragment>`)
  }
  material.customProgramCacheKey = () => `night|${innerKey}`
  material.needsUpdate = true
  return material
}

// Fills the uniforms for this frame. beams: [{ x, y, z (game space), fx, fz, reach, half, k }],
// lamps: [{ x, y, z, k }]; game space has z = north, three's z = -north.
export function setNightLights(beams, lamps) {
  const B = NIGHT.uNLBeam.value
  let n = 0
  for (let i = 0; i < beams.length && n < MAX_BEAMS; i += 1) {
    const b = beams[i]
    B[n * 2].set(b.x, b.y, -b.z, b.k)
    B[n * 2 + 1].set(b.fx, -b.fz, b.reach, b.half)
    n += 1
  }
  NIGHT.uNLBeamN.value = n
  const L = NIGHT.uNLLamp.value
  let m = 0
  for (let j = 0; j < lamps.length && m < MAX_LAMPS; j += 1) {
    const l = lamps[j]
    L[m].set(l.x, l.y, -l.z, l.k)
    m += 1
  }
  NIGHT.uNLLampN.value = m
}
