import * as THREE from 'three';
import type { TerrainType } from '../shared/types.ts';

export interface EuropaTextureSet {
  surfaceTopoTex: THREE.DataTexture;
  caveIceTex: THREE.DataTexture;
  oceanWaveTex: THREE.DataTexture;
  dispose: () => void;
}

export const TERRAIN_KIND_INDEX: Record<TerrainType, number> = {
  'ice-land': 0,
  'dry-cavern': 1,
  'flooded-cavern': 2,
  'abyssal-ocean': 3,
  'hydrothermal-vent': 4,
};

function fract(x: number): number {
  return x - Math.floor(x);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function hash2Int(ix: number, iy: number, period: number, seed: number): number {
  const px = ((ix % period) + period) % period;
  const py = ((iy % period) + period) % period;
  const n = Math.sin(px * 127.1 + py * 311.7 + seed * 74.7) * 43758.5453123;
  return fract(n);
}

function periodicValueNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep(x - ix);
  const fy = smoothstep(y - iy);

  const a = hash2Int(ix, iy, period, seed);
  const b = hash2Int(ix + 1, iy, period, seed);
  const c = hash2Int(ix, iy + 1, period, seed);
  const d = hash2Int(ix + 1, iy + 1, period, seed);

  return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
}

function periodicFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += amp * periodicValueNoise(u, v, freq, seed + o * 19.31);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

function periodicWorley(u: number, v: number, period: number, seed: number): { f1: number; edge: number } {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);

  let d1 = 99;
  let d2 = 99;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      const cy = iy + dy;
      const jx = hash2Int(cx, cy, period, seed);
      const jy = hash2Int(cx, cy, period, seed + 41.7);
      const px = cx + 0.15 + 0.7 * jx;
      const py = cy + 0.15 + 0.7 * jy;
      const dist = Math.hypot(px - x, py - y);
      if (dist < d1) {
        d2 = d1;
        d1 = dist;
      } else if (dist < d2) {
        d2 = dist;
      }
    }
  }

  return {
    f1: clamp01(d1),
    edge: clamp01(d2 - d1),
  };
}

/**
 * Encodes a seamless RGBA DataTexture from scalar channels (r, g, heightForNormals)
 * with central-difference normal slopes stored in B and A.
 */
function buildNormalEncodedTexture(
  size: number,
  sampleFn: (u: number, v: number) => { r: number; g: number; h: number },
  slopeScale: number,
  maxAnisotropy: number
): THREE.DataTexture {
  const rBuf = new Float32Array(size * size);
  const gBuf = new Float32Array(size * size);
  const hBuf = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const s = sampleFn(u, v);
      rBuf[idx] = clamp01(s.r);
      gBuf[idx] = clamp01(s.g);
      hBuf[idx] = s.h;
    }
  }

  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const idx = y * size + x;

      const dhdu = (hBuf[y * size + xp] - hBuf[y * size + xm]) * slopeScale;
      const dhdv = (hBuf[yp * size + x] - hBuf[ym * size + x]) * slopeScale;

      data[idx * 4] = Math.round(rBuf[idx] * 255);
      data[idx * 4 + 1] = Math.round(gBuf[idx] * 255);
      data[idx * 4 + 2] = Math.round(clamp01(0.5 + dhdu * 0.5) * 255);
      data[idx * 4 + 3] = Math.round(clamp01(0.5 + dhdv * 0.5) * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates seamless tileable procedural textures for all 3 Europan shells:
 *  - Surface: crisscrossing tectonic lineae double-ridges + chaos ice plains
 *  - Ice Caves: crystalline Worley facets + deep crevasse ribs + brine basins
 *  - Sea: smooth swell interference + caustic ripples
 */
export function createEuropaTextureSet(maxAnisotropy: number): EuropaTextureSet {
  const size = 256;

  // 1. Surface Europan Topography (lineae bands + chaos blocks)
  const lineaeDirs: Array<{ nx: number; ny: number; freq: number; phase: number; width: number }> = [
    { nx: 1, ny: 1, freq: 2, phase: 0.14, width: 0.14 },
    { nx: 2, ny: -1, freq: 2, phase: 0.48, width: 0.12 },
    { nx: 1, ny: -2, freq: 3, phase: 0.72, width: 0.11 },
    { nx: 3, ny: 1, freq: 2, phase: 0.31, width: 0.10 },
    { nx: 0, ny: 1, freq: 4, phase: 0.63, width: 0.09 },
  ];

  const surfaceTopoTex = buildNormalEncodedTexture(
    size,
    (u, v) => {
      const warpU = u + (periodicFbm(u, v, 4, 3, 3.1) - 0.5) * 0.08;
      const warpV = v + (periodicFbm(u, v, 4, 3, 9.7) - 0.5) * 0.08;

      let lineaeRidge = 0;
      let centralTrough = 0;
      for (const band of lineaeDirs) {
        const d = fract((warpU * band.nx + warpV * band.ny) * band.freq + band.phase);
        const dist = Math.abs(d - 0.5) * 2.0; // 0 at center, 1 away
        // Double ridge profile: slight trough at center, raised shoulders flanking it
        const shoulder = Math.exp(-Math.pow((dist - band.width * 0.42) / (band.width * 0.32), 2));
        const trough = Math.exp(-Math.pow(dist / (band.width * 0.18), 2));
        lineaeRidge = Math.max(lineaeRidge, shoulder);
        centralTrough = Math.max(centralTrough, trough * 0.65);
      }

      const chaos = periodicFbm(u, v, 6, 4, 21.4);
      const microIce = periodicWorley(u, v, 10, 55.2).edge;
      const height = clamp01(0.45 + (chaos - 0.5) * 0.35 + lineaeRidge * 0.34 - centralTrough * 0.25 + (microIce - 0.3) * 0.12);

      return {
        r: clamp01(lineaeRidge * 0.85 + centralTrough * 0.35),
        g: clamp01(chaos * 0.68 + microIce * 0.32),
        h: height,
      };
    },
    3.6,
    maxAnisotropy
  );

  // 2. Ice Caves (crystalline facets + stalactite ribs + brine pools)
  const caveIceTex = buildNormalEncodedTexture(
    size,
    (u, v) => {
      const wA = periodicWorley(u, v, 6, 13.7);
      const wB = periodicWorley(u, v, 12, 71.9);
      const crystalFacet = clamp01(1.0 - wA.edge * 2.1);
      const subCrevasse = clamp01(1.0 - wB.edge * 2.3);
      const frostNoise = periodicFbm(u, v, 8, 3, 37.5);
      const basin = clamp01(1.0 - wA.f1 * 1.35);
      const height = clamp01(0.5 + crystalFacet * 0.32 + subCrevasse * 0.18 - basin * 0.34 + (frostNoise - 0.5) * 0.18);

      return {
        r: clamp01(crystalFacet * 0.72 + subCrevasse * 0.28),
        g: clamp01(basin * 0.78 + frostNoise * 0.22),
        h: height,
      };
    },
    4.2,
    maxAnisotropy
  );

  // 3. Subsurface Sea (smooth rolling swells + caustic ribbons)
  const oceanWaveTex = buildNormalEncodedTexture(
    size,
    (u, v) => {
      const w1 = Math.sin((u * 3 + v * 2) * Math.PI * 2) * 0.5 + 0.5;
      const w2 = Math.cos((u * 2 - v * 4) * Math.PI * 2 + 1.1) * 0.5 + 0.5;
      const swellFbm = periodicFbm(u, v, 4, 3, 88.4);
      const causticWorley = periodicWorley(u + swellFbm * 0.06, v - swellFbm * 0.05, 6, 44.1);
      const caustic = Math.pow(clamp01(1.0 - causticWorley.edge * 2.2), 1.6);
      const waveH = clamp01(w1 * 0.26 + w2 * 0.24 + swellFbm * 0.38 + caustic * 0.12);

      return {
        r: waveH,
        g: caustic,
        h: waveH,
      };
    },
    2.8,
    maxAnisotropy
  );

  return {
    surfaceTopoTex,
    caveIceTex,
    oceanWaveTex,
    dispose: () => {
      surfaceTopoTex.dispose();
      caveIceTex.dispose();
      oceanWaveTex.dispose();
    },
  };
}

export interface EuropaShaderHandle {
  uniforms: {
    uTerrainKind: { value: number };
    uFogged: { value: number };
    uSeed: { value: number };
  };
}

/**
 * Extends a Three.js MeshStandardMaterial with seamless spherical triplanar PBR texturing
 * for Europa's Surface topography, Ice Caves, and gently animated Subsurface Sea.
 * Uses a single shared customProgramCacheKey so all 136 cells compile one GPU shader program.
 */
export function applyEuropaLayerShader(
  material: THREE.MeshStandardMaterial,
  textures: EuropaTextureSet,
  sharedTimeUniform: { value: number },
  terrain: TerrainType,
  seed: number
): EuropaShaderHandle {
  const uniforms = {
    uTime: sharedTimeUniform,
    uTexSurface: { value: textures.surfaceTopoTex },
    uTexCaves: { value: textures.caveIceTex },
    uTexOcean: { value: textures.oceanWaveTex },
    uTerrainKind: { value: TERRAIN_KIND_INDEX[terrain] },
    uFogged: { value: 0 },
    uSeed: { value: seed },
  };

  material.customProgramCacheKey = () => 'europa-layer-pbr-v1';

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader =
      `
      attribute float aCapFactor;
      uniform float uTime;
      uniform float uTerrainKind;
      uniform float uFogged;
      varying vec3 vEuropaPos;
      varying float vCapFactor;
      ` + shader.vertexShader;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
      #include <begin_vertex>
      vEuropaPos = position;
      vCapFactor = aCapFactor;
      if (uTerrainKind > 2.5 && aCapFactor > 0.02) {
        vec3 nDir = normalize(position);
        float swell =
          sin(position.x * 3.6 + position.z * 1.9 + uTime * 0.72) * 0.0085 +
          cos(position.z * 3.3 - position.y * 2.4 - uTime * 0.56) * 0.0075 +
          sin((position.y + position.x) * 5.1 + uTime * 0.94) * 0.0045;
        transformed += nDir * (swell * aCapFactor * (1.0 - uFogged * 0.75));
      }
      `
    );

    shader.fragmentShader =
      `
      uniform float uTime;
      uniform sampler2D uTexSurface;
      uniform sampler2D uTexCaves;
      uniform sampler2D uTexOcean;
      uniform float uTerrainKind;
      uniform float uFogged;
      uniform float uSeed;
      varying vec3 vEuropaPos;
      varying float vCapFactor;

      vec4 sampleTriplanar(sampler2D tex, vec3 dir, float scale, vec2 shift) {
        vec3 w = pow(abs(dir), vec3(4.0));
        w /= max(w.x + w.y + w.z, 1e-4);
        vec4 xP = texture2D(tex, dir.yz * scale + shift);
        vec4 yP = texture2D(tex, dir.xz * scale + shift);
        vec4 zP = texture2D(tex, dir.xy * scale + shift);
        return xP * w.x + yP * w.y + zP * w.z;
      }
      ` + shader.fragmentShader;

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `
      #include <color_fragment>
      vec3 eDir = normalize(vEuropaPos);
      float capMask = clamp(vCapFactor, 0.25, 1.0);
      vec2 europaNormalSlope = vec2(0.0);
      float europaRoughness = 0.5;

      if (uTerrainKind < 0.5) {
        // Surface: icy plains + reddish-ochre lineae ridges + chaos terrain
        vec4 macroS = sampleTriplanar(uTexSurface, eDir, 0.58, vec2(0.11, 0.07));
        vec4 microS = sampleTriplanar(uTexSurface, eDir, 1.85, vec2(0.37, 0.53));
        float lineae = clamp(macroS.r * 0.78 + microS.r * 0.35, 0.0, 1.0);
        float frost = clamp(macroS.g * 0.55 + microS.g * 0.45, 0.0, 1.0);

        vec3 ochreRidge = vec3(0.56, 0.33, 0.25);
        vec3 frostGlaze = vec3(0.42, 0.56, 0.70);
        vec3 texTint = mix(diffuseColor.rgb * (0.76 + 0.44 * frost), frostGlaze, smoothstep(0.62, 0.92, frost) * 0.38);
        texTint = mix(texTint, ochreRidge * 0.72 + diffuseColor.rgb * 0.35, smoothstep(0.40, 0.88, lineae) * 0.68);
        diffuseColor.rgb = mix(diffuseColor.rgb, texTint, 1.0 - uFogged * 0.86);

        europaNormalSlope = ((macroS.ba - 0.5) * 1.45 + (microS.ba - 0.5) * 0.85) * capMask;
        europaRoughness = mix(0.28, 0.82, smoothstep(0.25, 0.80, lineae));
      } else if (uTerrainKind < 2.5) {
        // Ice Caves (1 = dry-cavern, 2 = flooded-cavern)
        vec4 macroC = sampleTriplanar(uTexCaves, eDir, 0.82, vec2(0.23, 0.41));
        vec4 microC = sampleTriplanar(uTexCaves, eDir, 2.25, vec2(0.61, 0.19));
        float crystalRib = clamp(macroC.r * 0.72 + microC.r * 0.42, 0.0, 1.0);
        float basin = clamp(macroC.g * 0.75 + microC.g * 0.25, 0.0, 1.0);

        vec3 crystalIce = vec3(0.32, 0.56, 0.78);
        vec3 deepShadow = diffuseColor.rgb * 0.52;
        vec3 texTint = mix(deepShadow, diffuseColor.rgb * 1.18, 1.0 - basin * 0.65);
        texTint = mix(texTint, crystalIce * 0.68 + diffuseColor.rgb * 0.40, smoothstep(0.42, 0.90, crystalRib) * 0.74);

        if (uTerrainKind > 1.5) {
          // Flooded cavern: shimmering sub-glacial brine pools in deep basins
          float brinePool = smoothstep(0.45, 0.82, basin);
          float ripple = 0.5 + 0.5 * sin(eDir.x * 16.0 + eDir.z * 14.0 + uTime * 1.1);
          vec3 brineGlow = vec3(0.11, 0.48, 0.60) * (0.86 + 0.24 * ripple);
          texTint = mix(texTint, brineGlow, brinePool * 0.62);
          europaRoughness = mix(0.62, 0.12, brinePool);
        } else {
          europaRoughness = mix(0.68, 0.22, crystalRib);
        }

        diffuseColor.rgb = mix(diffuseColor.rgb, texTint, 1.0 - uFogged * 0.86);
        europaNormalSlope = ((macroC.ba - 0.5) * 1.65 + (microC.ba - 0.5) * 0.95) * capMask;
      } else {
        // Subsurface Sea (3 = abyssal-ocean, 4 = hydrothermal-vent)
        vec2 shiftA = vec2(uTime * 0.017, uTime * 0.011);
        vec2 shiftB = vec2(-uTime * 0.013, uTime * 0.019);
        vec4 waveA = sampleTriplanar(uTexOcean, eDir, 0.95, shiftA);
        vec4 waveB = sampleTriplanar(uTexOcean, eDir, 1.75, shiftB);

        float swell = clamp((waveA.r + waveB.r) * 0.5, 0.0, 1.0);
        float caustic = clamp(waveA.g * 0.55 + waveB.g * 0.55, 0.0, 1.0);

        vec3 abyssDark = diffuseColor.rgb * 0.62;
        vec3 crestTint = vec3(0.12, 0.42, 0.60);
        vec3 texTint = mix(abyssDark, diffuseColor.rgb * 1.25, swell);
        texTint = mix(texTint, crestTint, smoothstep(0.35, 0.95, caustic) * 0.55);

        if (uTerrainKind > 3.5) {
          // Hydrothermal Vent: warm mineral plume & emerald-amber vent chimney glow
          float pulse = 0.85 + 0.15 * sin(uTime * 1.35 + uSeed * 6.2831);
          float ventFocus = smoothstep(0.30, 0.95, vCapFactor);
          vec3 mineralAmber = vec3(0.72, 0.42, 0.18) * pulse;
          vec3 plumeTeal = vec3(0.16, 0.66, 0.56);
          texTint = mix(texTint, plumeTeal, ventFocus * 0.48);
          texTint = mix(texTint, mineralAmber, pow(ventFocus, 2.2) * (0.35 + 0.45 * caustic));
        }

        diffuseColor.rgb = mix(diffuseColor.rgb, texTint, 1.0 - uFogged * 0.86);
        europaNormalSlope = ((waveA.ba - 0.5) * 1.35 + (waveB.ba - 0.5) * 1.05) * capMask;
        europaRoughness = mix(0.24, 0.09, swell * 0.6 + caustic * 0.4);
      }
      `
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `
      #include <roughnessmap_fragment>
      roughnessFactor = mix(europaRoughness, 0.82, uFogged);
      `
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_maps>',
      `
      #include <normal_fragment_maps>
      vec3 refAxis = abs(normal.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
      vec3 tU = normalize(cross(refAxis, normal));
      vec3 tV = cross(normal, tU);
      float bumpStrength = mix(0.68, 0.12, uFogged);
      normal = normalize(normal + (tU * europaNormalSlope.x + tV * europaNormalSlope.y) * bumpStrength);
      `
    );
  };

  return { uniforms };
}
