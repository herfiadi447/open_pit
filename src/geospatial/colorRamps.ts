import type { ColorRamp, DEMGrid } from './types';

export type RGB = [number, number, number]; // 0..1 sRGB

function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function lerpRgb(a: RGB, b: RGB, t: number): RGB {
  const k = clamp01(t);
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function sampleStops(stops: [number, RGB][], t: number): RGB {
  const k = clamp01(t);
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (k <= t1) {
      return lerpRgb(c0, c1, (k - t0) / Math.max(1e-6, t1 - t0));
    }
  }
  return stops[stops.length - 1][1];
}

// Cartographic Hypsometric Terrain Ramp (deep slate-blue -> valley sage -> ochre -> amber -> summit stone)
const HYPSOMETRIC_STOPS: [number, RGB][] = [
  [0.0, [0.14, 0.28, 0.42]],
  [0.2, [0.21, 0.44, 0.45]],
  [0.42, [0.36, 0.54, 0.36]],
  [0.64, [0.69, 0.63, 0.36]],
  [0.84, [0.76, 0.46, 0.27]],
  [1.0, [0.89, 0.85, 0.78]],
];

// Slope Gradient Ramp (0 deg flat green-slate -> 25 deg haul amber -> 55+ deg highwall crimson)
const SLOPE_STOPS: [number, RGB][] = [
  [0.0, [0.16, 0.35, 0.34]],
  [0.22, [0.3, 0.56, 0.42]],
  [0.5, [0.85, 0.67, 0.24]],
  [0.78, [0.86, 0.38, 0.22]],
  [1.0, [0.68, 0.14, 0.18]],
];

// Realistic Ortho/Geological material base colors
const MATERIAL_PALETTE: Record<number, RGB> = {
  0: [0.24, 0.34, 0.22], // tropical vegetation / topsoil
  1: [0.64, 0.45, 0.29], // overburden laterite / claystone benches
  2: [0.16, 0.17, 0.19], // exposed coal seam / dark ore
  3: [0.56, 0.53, 0.47], // compacted gravel haul road
  4: [0.12, 0.31, 0.41], // pit sump pond
  5: [0.58, 0.41, 0.27], // overburden waste dump / laterite ore
  6: [0.34, 0.36, 0.39], // crushed aggregate / grey ore stockpile
  7: [0.43, 0.42, 0.39], // graded ROM stockyard pad
};

/** Evaluates diverging Cut (red) <-> Neutral (slate) <-> Fill (teal) DoD color. */
export function sampleDodColor(
  deltaZ: number,
  maxAbsDelta: number,
  lodThresholdM: number,
  insideRoi: boolean,
): RGB {
  if (!insideRoi) {
    return [0.22, 0.25, 0.28];
  }
  const absDz = Math.abs(deltaZ);
  if (absDz < lodThresholdM) {
    return [0.32, 0.36, 0.4]; // below LoD deadband
  }

  const norm = clamp01((absDz - lodThresholdM) / Math.max(0.5, maxAbsDelta - lodThresholdM));
  const boosted = Math.pow(norm, 0.72);

  if (deltaZ < 0) {
    // Cut: pale warm neutral -> terracotta red -> deep crimson
    return sampleStops(
      [
        [0.0, [0.68, 0.44, 0.4]],
        [0.45, [0.88, 0.35, 0.28]],
        [1.0, [0.62, 0.11, 0.14]],
      ],
      boosted,
    );
  }
  // Fill / Stockpile: pale seafoam -> survey teal -> deep cyan-emerald
  return sampleStops(
    [
      [0.0, [0.36, 0.62, 0.59]],
      [0.45, [0.18, 0.66, 0.61]],
      [1.0, [0.07, 0.45, 0.47]],
    ],
    boosted,
  );
}

/** Evaluates vertex/pixel sRGB color [0..1] for any supported cartographic color ramp. */
export function evaluateTerrainColor(params: {
  ramp: ColorRamp;
  dem: DEMGrid;
  index: number;
  slopeDeg: number;
  deltaZ: number;
  maxAbsDelta: number;
  lodThresholdM: number;
  insideRoi: boolean;
  dimOutsideRoi: boolean;
}): RGB {
  const {
    ramp,
    dem,
    index,
    slopeDeg,
    deltaZ,
    maxAbsDelta,
    lodThresholdM,
    insideRoi,
    dimOutsideRoi,
  } = params;

  const z = dem.z[index];
  const elevNorm = (z - dem.minZ) / Math.max(1e-3, dem.maxZ - dem.minZ);
  let color: RGB;

  if (ramp === 'dod') {
    color = sampleDodColor(deltaZ, maxAbsDelta, lodThresholdM, insideRoi);
  } else if (ramp === 'hypsometric') {
    color = sampleStops(HYPSOMETRIC_STOPS, elevNorm);
  } else if (ramp === 'slope') {
    color = sampleStops(SLOPE_STOPS, slopeDeg / 60);
  } else {
    // Realistic Ortho / Geology with subtle stratigraphic elevation banding & slope rock exposure
    const mat = dem.material[index];
    const base = MATERIAL_PALETTE[mat] ?? MATERIAL_PALETTE[1];
    const strata = Math.sin(z * 1.45) * 0.04;
    const slopeDark = clamp01(slopeDeg / 65) * 0.12;
    const heightLight = (elevNorm - 0.5) * 0.11;

    color = [
      clamp01(base[0] + strata + heightLight - slopeDark),
      clamp01(base[1] + strata * 0.8 + heightLight - slopeDark),
      clamp01(base[2] + strata * 0.6 + heightLight - slopeDark * 0.8),
    ];

    // Expose reddish-ochre subsoil on steep benches inside vegetated zones
    if (mat === 0 && slopeDeg > 24) {
      color = lerpRgb(color, [0.52, 0.38, 0.25], clamp01((slopeDeg - 24) / 22));
    }
  }

  if (dimOutsideRoi && !insideRoi && ramp !== 'dod') {
    // Gently desaturate & dim outside active ROI polygon so survey boundary stands out
    const lum = color[0] * 0.3 + color[1] * 0.59 + color[2] * 0.11;
    color = [
      (color[0] * 0.45 + lum * 0.55) * 0.62,
      (color[1] * 0.45 + lum * 0.55) * 0.62,
      (color[2] * 0.45 + lum * 0.55) * 0.62,
    ];
  }

  return color;
}
