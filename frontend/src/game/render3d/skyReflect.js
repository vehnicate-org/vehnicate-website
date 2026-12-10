// Sky reflections without an environment map. three's PMREM prefilter (needed by any envMap on
// a standard material) runs a 256-sample GGX loop that can hang the shader compiler on some
// Windows/ANGLE drivers and lose the WebGL context. So shiny materials instead reflect an
// analytic sky: the clock's own sky gradient (LIGHT.top / mid / bot, as the 2D sky paints it),
// dusty ground below the horizon, and the sun as a highlight that softens with roughness.
// It is added as image-based specular, weighted by three's own EnvironmentBRDF (Fresnel), so
// glass and car paint mirror the sky at grazing angles and barely at all face on.

import * as THREE from 'three'

const lin = (rgb, k = 1) => new THREE.Color().setRGB((rgb[0] / 255) * k, (rgb[1] / 255) * k, (rgb[2] / 255) * k, THREE.SRGBColorSpace)

// shared by every patched material: one update per frame covers them all
export const SKY = {
  uSkyTop: { value: new THREE.Color(0.3, 0.5, 0.8) },
  uSkyMid: { value: new THREE.Color(0.7, 0.8, 0.9) },
  uSkyBot: { value: new THREE.Color(0.8, 0.8, 0.8) },
  uSkyGround: { value: new THREE.Color(0.2, 0.18, 0.15) },
  uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
  uSunCol: { value: new THREE.Color(1, 1, 1) },
}

export function setSky(L) {
  SKY.uSkyTop.value.copy(lin(L.top, 0.9))
  SKY.uSkyMid.value.copy(lin(L.mid, 0.9))
  SKY.uSkyBot.value.copy(lin(L.bot, 0.9))
  SKY.uSkyGround.value.copy(lin([120, 110, 96], 0.5 * (0.2 + 0.8 * L.day) * (1 - 0.85 * L.night)))
  SKY.uSunDirW.value.set(L.sun[0], L.sun[1], -L.sun[2]).normalize()
  SKY.uSunCol.value.setRGB(L.tint[0], L.tint[1] * 0.96, L.tint[2] * 0.88).multiplyScalar(L.day)
}

const PARS = /* glsl */`
uniform vec3 uSkyTop;
uniform vec3 uSkyMid;
uniform vec3 uSkyBot;
uniform vec3 uSkyGround;
uniform vec3 uSunDirW;
uniform vec3 uSunCol;
uniform float uSkyK;
vec3 skyRadiance(vec3 r, float rough) {
  float y = r.y;
  vec3 sky = y > 0.25 ? mix(uSkyMid, uSkyTop, smoothstep(0.25, 1.0, y)) : mix(uSkyBot, uSkyMid, smoothstep(0.0, 0.25, y));
  // rough surfaces see a blurred sky: the horizon line softens into the ground
  vec3 c = mix(uSkyGround, sky, smoothstep(-0.05 - 0.4 * rough, 0.02 + 0.2 * rough, y));
  float s = max(dot(r, uSunDirW), 0.0);
  float a = rough * rough;
  float spec = pow(s, mix(3000.0, 6.0, sqrt(a))) * mix(60.0, 0.6, sqrt(a));
  return c + uSunCol * spec;
}
`

const APPLY = /* glsl */`
{
  vec3 nW = inverseTransformDirection(normal, viewMatrix);
  vec3 vW = inverseTransformDirection(geometryViewDir, viewMatrix);
  vec3 rW = reflect(-vW, nW);
  vec3 envF = EnvironmentBRDF(normal, geometryViewDir, material.specularColor, material.specularF90, material.roughness);
  reflectedLight.indirectSpecular += skyRadiance(rW, material.roughness) * envF * uSkyK;
}
`

// Adds the sky reflection to a MeshStandardMaterial (keeping any onBeforeCompile it has).
export function addSkyReflection(material, strength = 1) {
  const inner = material.onBeforeCompile
  const innerKey = material.customProgramCacheKey ? material.customProgramCacheKey() : ''
  const k = { value: strength }
  material.userData.skyK = k
  material.onBeforeCompile = (shader, renderer) => {
    if (inner) inner.call(material, shader, renderer)
    Object.assign(shader.uniforms, SKY, { uSkyK: k })
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}`)
      .replace('#include <aomap_fragment>', `${APPLY}\n#include <aomap_fragment>`)
  }
  const innerSrc = inner ? inner.toString().length : 0
  material.customProgramCacheKey = () => `sky|${innerKey}|${innerSrc}`
  material.needsUpdate = true
  return material
}
