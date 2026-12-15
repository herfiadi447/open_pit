import { sampleBilinear } from './geometry';
import type {
  CRSInfo,
  DEMGrid,
  GCPMarker,
  MaterialClass,
  Point2D,
  Point3D,
  PresetROI,
  SiteDataset,
  SurveyEpoch,
} from './types';

/** Deterministic seeded value noise (quintic smoothstep) for reproducible geological relief. */
function hash2(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function smoothNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = fade(x - ix);
  const fy = fade(y - iy);

  const v00 = hash2(ix, iy, seed);
  const v10 = hash2(ix + 1, iy, seed);
  const v01 = hash2(ix, iy + 1, seed);
  const v11 = hash2(ix + 1, iy + 1, seed);

  const a = v00 + (v10 - v00) * fx;
  const b = v01 + (v11 - v01) * fx;
  return a + (b - a) * fy;
}

function fbm(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += smoothNoise(x * freq, y * freq, seed + i * 31) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.02;
  }
  return sum / norm - 0.5;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Quantizes a continuous pit depth profile into realistic mining benches (batter + catch berm). */
function benchedProfile(depth: number, benchHeight: number, bermSharpness = 0.28): number {
  if (depth <= 0) return 0;
  const n = depth / benchHeight;
  const step = Math.floor(n);
  const frac = n - step;
  // Flat catch berm on first portion of each bench, steep batter slope on remainder
  const ramp = smoothstep(bermSharpness, 0.92, frac);
  return (step + ramp) * benchHeight;
}

/** Generates a crosshatch UAV double-grid photogrammetry flight plan over the site. */
function buildUavFlightLines(width: number, height: number, altitudeZ: number): Point3D[][] {
  const lines: Point3D[][] = [];
  const margin = 14;
  const spacing = 36;

  // Primary E-W flight strips
  const ewPath: Point3D[] = [];
  let dir = 1;
  for (let y = margin; y <= height - margin; y += spacing) {
    const xStart = dir === 1 ? margin : width - margin;
    const xEnd = dir === 1 ? width - margin : margin;
    const steps = 6;
    for (let s = 0; s <= steps; s++) {
      ewPath.push({
        x: xStart + ((xEnd - xStart) * s) / steps,
        y,
        z: altitudeZ,
      });
    }
    dir *= -1;
  }
  lines.push(ewPath);

  // Secondary N-S cross-strips (double-grid for steep pit highwalls)
  const nsPath: Point3D[] = [];
  dir = 1;
  for (let x = margin + 12; x <= width - margin; x += spacing * 1.45) {
    const yStart = dir === 1 ? margin : height - margin;
    const yEnd = dir === 1 ? height - margin : margin;
    const steps = 5;
    for (let s = 0; s <= steps; s++) {
      nsPath.push({
        x,
        y: yStart + ((yEnd - yStart) * s) / steps,
        z: altitudeZ + 3,
      });
    }
    dir *= -1;
  }
  lines.push(nsPath);

  return lines;
}

function buildEllipsePolygon(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angleRad: number,
  segments = 24,
): Point2D[] {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const pts: Point2D[] = [];
  for (let i = 0; i < segments; i++) {
    const th = (i / segments) * Math.PI * 2;
    const lx = Math.cos(th) * rx;
    const ly = Math.sin(th) * ry;
    pts.push({
      x: cx + lx * cos - ly * sin,
      y: cy + lx * sin + ly * cos,
    });
  }
  return pts;
}

/**
 * Generates a realistic 3-epoch open-pit coal mine UAV photogrammetry dataset
 * (WGS 84 / UTM Zone 50S — Block Sangatta Utara, Kalimantan Timur).
 */
export function generateOpenPitDataset(): SiteDataset {
  const cols = 160;
  const rows = 160;
  const cellSize = 1.5; // 240m x 240m survey block
  const width = (cols - 1) * cellSize;
  const height = (rows - 1) * cellSize;

  const crs: CRSInfo = {
    code: 'EPSG:32750',
    name: 'WGS 84 / UTM Zone 50S',
    siteName: 'Pit Utara B-04 · Kutai Timur (Simulasi UAV)',
    originEasting: 562400,
    originNorthing: 100250,
    droneModel: 'DJI Matrice 350 RTK + Zenmuse P1 (35mm)',
    sensorSpec: '45 MP Full-Frame · RTK-PPK Fixed',
    flightAltitudeAglM: 95,
    overlapFrontPct: 80,
    overlapSidePct: 75,
    gsdCm: 2.8,
    verticalRmseM: 0.042,
    horizontalRmseM: 0.025,
    gcpCount: 5,
  };

  // Helper to synthesize a single epoch surface
  const synthesizeEpoch = (
    stage: 0 | 1 | 2,
    noiseSeed: number,
    rmseZ: number,
  ): DEMGrid => {
    const z = new Float32Array(cols * rows);
    const material = new Uint8Array(cols * rows);
    let minZ = Infinity;
    let maxZ = -Infinity;

    // Pit strike rotation ~28 deg
    const cosA = Math.cos(0.49);
    const sinA = Math.sin(0.49);

    // Pit deepens and advances northward across epochs T0 -> T1 -> T2
    const pitCx = 96 + stage * 4.5;
    const pitCy = 104 + stage * 5.0;
    const pitRx = 62 + stage * 5.5;
    const pitRy = 47 + stage * 4.5;
    const maxPitDepth = 23 + stage * 6.8;

    // NE Waste Dump grows in terraced lifts across epochs
    const dumpCx = 186;
    const dumpCy = 178;
    const dumpMaxLift = stage === 0 ? 5.2 : stage === 1 ? 12.8 : 18.4;
    const dumpRadiusX = 36 + stage * 5.0;
    const dumpRadiusY = 30 + stage * 4.0;

    // Temporary ROM coal pile deposited near SE haul exit in T1/T2
    const romCx = 184;
    const romCy = 66;
    const romHeight = stage === 0 ? 0 : stage === 1 ? 3.8 : 7.6;

    for (let r = 0; r < rows; r++) {
      const y = r * cellSize;
      for (let c = 0; c < cols; c++) {
        const x = c * cellSize;
        const idx = r * cols + c;

        // 1. Natural original topography (~94m - 107m ASL gentle ridge)
        const regionalSlope = 98.5 + (y - 120) * 0.032 - (x - 120) * 0.018;
        const ridge =
          fbm(x * 0.012, y * 0.012, 11, 4) * 9.5 + fbm(x * 0.04, y * 0.04, 29, 3) * 1.4;
        let elev = regionalSlope + ridge;
        let mat: MaterialClass = 0; // surrounding vegetation/topsoil

        // 2. Open-Pit Excavation with realistic stepped benches
        const dxP = x - pitCx;
        const dyP = y - pitCy;
        const lx = dxP * cosA + dyP * sinA;
        const ly = -dxP * sinA + dyP * cosA;
        const warp = fbm(x * 0.025, y * 0.025, 73, 2) * 0.14;
        const normDist = Math.hypot(lx / pitRx, ly / pitRy) + warp;

        if (normDist < 1.04) {
          // Smooth bowl depth profile quantized into 6.5m benches
          const rawDepth = Math.pow(clamp(1 - normDist / 1.02, 0, 1), 0.72) * maxPitDepth;
          let pitCut = benchedProfile(rawDepth, 6.2, 0.27);

          // Spiral haul ramp along southern & eastern pit wall
          const angle = Math.atan2(ly, lx);
          const rampBand = Math.abs(normDist - (0.58 + 0.14 * Math.sin(angle - 0.5)));
          const isRampArc = angle > -1.35 && angle < 0.85;
          let onRamp = false;
          if (isRampArc && rampBand < 0.078 && rawDepth > 2.2) {
            const rampProgress = clamp((angle + 1.35) / 2.2, 0, 1);
            const targetRampCut = (1 - rampProgress) * (maxPitDepth * 0.74);
            const blend = 1 - smoothstep(0.035, 0.078, rampBand);
            pitCut = pitCut * (1 - blend) + targetRampCut * blend;
            if (blend > 0.55) onRamp = true;
          }

          // Subtle blast/excavator micro-roughness inside pit
          const excRough = fbm(x * 0.11, y * 0.11, 101 + stage * 7, 2) * 0.45;
          elev -= Math.max(0, pitCut + excRough * smoothstep(0, 3, pitCut));

          if (onRamp) {
            mat = 3; // haul road gravel
          } else if (pitCut > maxPitDepth * 0.78) {
            // Deepest pit floor: sump pocket on far west floor + exposed coal seam
            if (lx < -8 && pitCut > maxPitDepth * 0.88) {
              mat = 4; // sump water / wet floor
            } else {
              mat = 2; // exposed coal seam
            }
          } else if (pitCut > 1.5) {
            mat = 1; // overburden laterite / claystone bench
          }
        }

        // 3. Main surface haul road connecting SE pit exit to NE dump & ROM pad
        const roadDist1 = Math.abs(x - 156 - Math.sin((y - 70) * 0.025) * 10);
        if (roadDist1 < 6.5 && y > 45 && y < 168 && mat !== 1 && mat !== 2) {
          const roadBlend = 1 - smoothstep(3.5, 6.5, roadDist1);
          const gradedElev = regionalSlope + fbm(x * 0.012, y * 0.012, 11, 2) * 3.0;
          elev = elev * (1 - roadBlend * 0.75) + gradedElev * (roadBlend * 0.75);
          if (roadBlend > 0.45) mat = 3;
        }

        // 4. Northeast Overburden Waste Dump (terraced fill lifts)
        const dxD = (x - dumpCx) / dumpRadiusX;
        const dyD = (y - dumpCy) / dumpRadiusY;
        const dumpWarp = fbm(x * 0.03, y * 0.03, 149, 2) * 0.16;
        const dDist = Math.hypot(dxD, dyD) + dumpWarp;

        if (dDist < 1.0 && dumpMaxLift > 0) {
          const flatTop = smoothstep(1.0, 0.36, dDist);
          const rawLift = flatTop * dumpMaxLift;
          const terracedLift = benchedProfile(rawLift, 5.5, 0.22);
          const dumpTexture = fbm(x * 0.09, y * 0.09, 211 + stage * 13, 3) * 0.75;
          const totalLift = Math.max(0, terracedLift + dumpTexture * flatTop);
          elev += totalLift;
          if (totalLift > 0.6) mat = 5; // waste dump fill
        }

        // 5. SE Temporary ROM Stockpile (deposited in T1 -> T2)
        if (romHeight > 0) {
          const dxR = (x - romCx) / 21;
          const dyR = (y - romCy) / 16;
          const rDist = Math.hypot(dxR, dyR) + fbm(x * 0.05, y * 0.05, 311, 2) * 0.1;
          if (rDist < 1.0) {
            const pile = Math.pow(clamp(1 - rDist, 0, 1), 1.05) * romHeight;
            elev += pile;
            if (pile > 0.45) mat = 6; // coal stockpile
          }
        }

        // 6. Photogrammetric RTK-UAV surface measurement noise (Gaussian-like ~rmseZ)
        const u1 = hash2(c * 3 + 17, r * 3 + 29, noiseSeed) - 0.5;
        const u2 = hash2(c * 5 + 41, r * 5 + 7, noiseSeed + 99) - 0.5;
        elev += (u1 + u2) * rmseZ * 1.65;

        z[idx] = elev;
        material[idx] = mat;
        if (elev < minZ) minZ = elev;
        if (elev > maxZ) maxZ = elev;
      }
    }

    return { cols, rows, cellSize, width, height, z, material, minZ, maxZ };
  };

  const demT0 = synthesizeEpoch(0, 1001, 0.041);
  const demT1 = synthesizeEpoch(1, 2003, 0.043);
  const demT2 = synthesizeEpoch(2, 3007, 0.039);

  const epochs: SurveyEpoch[] = [
    {
      id: 'T0',
      shortLabel: 'T0 · Jan 2026',
      label: 'Epoch T0 — Baseline (15 Jan 2026)',
      date: '2026-01-15',
      description: 'Kondisi awal pit 3 jenjang & landasan disposal NE sebelum produksi Q1.',
      dem: demT0,
      gsdCm: 2.8,
      pointCount: 4_820_000,
      rmseZ: 0.041,
    },
    {
      id: 'T1',
      shortLabel: 'T1 · Feb 2026',
      label: 'Epoch T1 — Progres Bulan 1 (15 Feb 2026)',
      date: '2026-02-15',
      description: 'Pushback dinding utara, penggalian seam bawah, dan penimbunan lift-1 OB.',
      dem: demT1,
      gsdCm: 2.7,
      pointCount: 5_140_000,
      rmseZ: 0.043,
    },
    {
      id: 'T2',
      shortLabel: 'T2 · Mar 2026',
      label: 'Epoch T2 — Progres Bulan 2 (15 Mar 2026)',
      date: '2026-03-15',
      description: 'Pendalaman lantai pit & sump, penimbunan lift-2 disposal, & ROM pile SE.',
      dem: demT2,
      gsdCm: 2.6,
      pointCount: 5_390_000,
      rmseZ: 0.039,
    },
  ];

  const rois: PresetROI[] = [
    {
      id: 'full_block',
      name: 'Seluruh Blok Survei (240 × 240 m)',
      shortName: 'Full Block',
      description: 'Evaluasi cut & fill keseluruhan area tambang termasuk pit, jalan angkut, dan disposal.',
      polygon: [
        { x: 6, y: 6 },
        { x: width - 6, y: 6 },
        { x: width - 6, y: height - 6 },
        { x: 6, y: height - 6 },
      ],
      defaultCommodityId: 'overburden',
      kind: 'full',
    },
    {
      id: 'active_pit',
      name: 'Zona Galian Pit Aktif (Cut Zone)',
      shortName: 'Active Pit',
      description: 'Batas crest pit utara untuk menghitung total volume galian (BCM) dan progres penambangan.',
      polygon: buildEllipsePolygon(104, 112, 76, 60, 0.49, 24),
      defaultCommodityId: 'overburden',
      kind: 'pit',
    },
    {
      id: 'ne_disposal',
      name: 'Disposal Timbunan OB Timur Laut (Fill Zone)',
      shortName: 'NE Disposal',
      description: 'Area waste dump overburden untuk memverifikasi faktor muai (swell factor) & kapasitas timbunan.',
      polygon: buildEllipsePolygon(186, 178, 49, 41, 0.05, 22),
      defaultCommodityId: 'overburden',
      kind: 'dump',
    },
    {
      id: 'se_rom',
      name: 'Temporary ROM Coal Pad (SE)',
      shortName: 'SE ROM Pad',
      description: 'Tumpukan batubara sementara di dekat akses ramp selatan-timur.',
      polygon: buildEllipsePolygon(184, 66, 25, 20, 0, 20),
      defaultCommodityId: 'coal_bituminous',
      kind: 'stockpile',
    },
  ];

  const gcpCoords: [string, number, number, number][] = [
    ['GCP-01', 22, 24, 1.9],
    ['GCP-02', 218, 26, 2.4],
    ['GCP-03', 216, 218, 2.1],
    ['GCP-04', 24, 214, 1.7],
    ['GCP-05', 148, 122, 2.8],
  ];

  const gcps: GCPMarker[] = gcpCoords.map(([id, x, y, residualCm]) => ({
    id,
    x,
    y,
    z: sampleBilinear(demT2.z, cols, rows, cellSize, x, y),
    residualCm,
  }));

  return {
    mode: 'open_pit',
    crs,
    epochs,
    rois,
    gcps,
    flightLines: buildUavFlightLines(width, height, demT0.maxZ + 38),
    defaultTransect: [
      { x: 32, y: 58 },
      { x: 212, y: 186 },
    ],
  };
}

/**
 * Generates a realistic ROM Coal & Aggregate Stockyard UAV photogrammetry dataset
 * sitting on a graded sloped drainage pad (1.9% grade) so TIN vs Best-Fit vs Lowest-Point
 * base-surface calculations demonstrate true surveying differences.
 */
export function generateStockpileDataset(): SiteDataset {
  const cols = 150;
  const rows = 150;
  const cellSize = 1.2; // 180m x 180m stockyard
  const width = (cols - 1) * cellSize;
  const height = (rows - 1) * cellSize;

  const crs: CRSInfo = {
    code: 'EPSG:32750',
    name: 'WGS 84 / UTM Zone 50S',
    siteName: 'ROM Stockyard Jetty · Kutai Timur (Simulasi UAV)',
    originEasting: 564120,
    originNorthing: 101800,
    droneModel: 'DJI Mavic 3 Enterprise RTK',
    sensorSpec: '20 MP 4/3 CMOS Mechanical Shutter · RTK',
    flightAltitudeAglM: 60,
    overlapFrontPct: 85,
    overlapSidePct: 75,
    gsdCm: 1.6,
    verticalRmseM: 0.024,
    horizontalRmseM: 0.015,
    gcpCount: 5,
  };

  const z = new Float32Array(cols * rows);
  const material = new Uint8Array(cols * rows);
  let minZ = Infinity;
  let maxZ = -Infinity;

  // Also synthesize a "True Graded Pad" baseline (for validation reference)
  const zPadOnly = new Float32Array(cols * rows);
  const matPadOnly = new Uint8Array(cols * rows);
  let padMinZ = Infinity;
  let padMaxZ = -Infinity;

  for (let r = 0; r < rows; r++) {
    const y = r * cellSize;
    for (let c = 0; c < cols; c++) {
      const x = c * cellSize;
      const idx = r * cols + c;

      // Graded ROM pad sloping ~1.9% from NW (54.4m) down to SE (50.6m) + subtle drainage crown
      let padElev =
        52.5 +
        (y - 90) * 0.0155 -
        (x - 90) * 0.0115 +
        fbm(x * 0.02, y * 0.02, 503, 3) * 0.45;

      let mat: MaterialClass = 7; // compacted gravel ROM pad

      // Perimeter safety bund & vegetated yard boundary
      const edgeDist = Math.min(x, width - x, y, height - y);
      if (edgeDist < 10) {
        const bund = Math.exp(-Math.pow((edgeDist - 6.5) / 2.2, 2)) * 1.45;
        padElev += bund;
        if (edgeDist < 4.5) mat = 0;
      }

      // Main internal haulway loop
      if (Math.abs(y - 94) < 6.5 && x > 14 && x < 166) {
        mat = 3;
      }

      zPadOnly[idx] = padElev;
      matPadOnly[idx] = mat;
      if (padElev < padMinZ) padMinZ = padElev;
      if (padElev > padMaxZ) padMaxZ = padElev;

      let elev = padElev;

      // --- SP-01: Main Coal ROM Elongated Ridge Windrow (North-West Sector) ---
      // Segment spine from (42, 134) to (106, 130)
      {
        const ax = 44;
        const ay = 136;
        const bx = 104;
        const by = 130;
        const vx = bx - ax;
        const vy = by - ay;
        const t = clamp(((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy), 0, 1);
        const cx = ax + vx * t;
        const cy = ay + vy * t;
        const dist = Math.hypot(x - cx, y - cy);
        const radius = 23.5 + Math.sin(t * Math.PI) * 3.5 + fbm(x * 0.08, y * 0.08, 601, 2) * 2.2;

        if (dist < radius) {
          // Angle of repose ~36 deg -> slope ~0.72, capped by flat dozer crest
          const coneH = (radius - dist) * 0.68;
          const crestCap = 11.4 + Math.sin(t * Math.PI * 2.2) * 1.1;
          let h = Math.min(coneH, crestCap) * smoothstep(radius, radius - 3.2, dist);
          // Realistic wheel-loader reclaimer notch on south flank
          const notchDist = Math.hypot(x - 74, y - 114);
          if (notchDist < 10) {
            h *= 1 - 0.58 * smoothstep(10, 2.5, notchDist);
          }
          h += fbm(x * 0.14, y * 0.14, 619, 3) * 0.55 * smoothstep(0, 2, h);
          if (h > 0.12) {
            elev += h;
            mat = 2; // dark bituminous coal stockpile
          }
        }
      }

      // --- SP-02: Crushed Andesite Conical Radial-Stacker Pile (South-West Sector) ---
      {
        const cx = 56;
        const cy = 50;
        const angle = Math.atan2(y - cy, x - cx);
        const rill = Math.sin(angle * 11) * 0.65 + fbm(x * 0.09, y * 0.09, 709, 2) * 1.4;
        const dist = Math.hypot(x - cx, y - cy);
        const radius = 23.0 + rill;

        if (dist < radius) {
          const frac = clamp(1 - dist / radius, 0, 1);
          // Classic conical radial stacker (~37 deg repose, rounded peak)
          const h = Math.pow(frac, 0.92) * 12.6 + fbm(x * 0.15, y * 0.15, 733, 2) * 0.35 * frac;
          if (h > 0.12) {
            elev += h;
            mat = 6; // crushed aggregate / ore stockpile
          }
        }
      }

      // --- SP-03: High-Grade Blended Ore Kidney Pile (South-East Sloped Corner) ---
      {
        // Two overlapping lobes forming an irregular kidney footprint
        const d1 = Math.hypot((x - 126) / 22, (y - 46) / 16);
        const d2 = Math.hypot((x - 142) / 17, (y - 62) / 19);
        const warp = fbm(x * 0.07, y * 0.07, 811, 2) * 0.14;
        const h1 = Math.max(0, 1 - (d1 + warp)) * 9.8;
        const h2 = Math.max(0, 1 - (d2 + warp)) * 8.4;
        // Smooth union of lobes
        let h = Math.max(h1, h2) + Math.min(h1, h2) * 0.22;
        h = Math.min(h, 9.4) + fbm(x * 0.13, y * 0.13, 829, 3) * 0.45 * smoothstep(0, 2, h);
        if (h > 0.15) {
          elev += h;
          mat = 5; // lateritic/blended ore tone
        }
      }

      // Photogrammetry RTK measurement noise (~2.4 cm vertical RMSE)
      const u1 = hash2(c * 3 + 7, r * 3 + 19, 901) - 0.5;
      const u2 = hash2(c * 5 + 13, r * 5 + 31, 977) - 0.5;
      elev += (u1 + u2) * 0.024 * 1.65;

      z[idx] = elev;
      material[idx] = mat;
      if (elev < minZ) minZ = elev;
      if (elev > maxZ) maxZ = elev;
    }
  }

  const demStockyard: DEMGrid = {
    cols,
    rows,
    cellSize,
    width,
    height,
    z,
    material,
    minZ,
    maxZ,
  };

  const demPad: DEMGrid = {
    cols,
    rows,
    cellSize,
    width,
    height,
    z: zPadOnly,
    material: matPadOnly,
    minZ: padMinZ,
    maxZ: padMaxZ,
  };

  const epochs: SurveyEpoch[] = [
    {
      id: 'PAD_BASE',
      shortLabel: 'Base Pad',
      label: 'Graded ROM Floor Reference',
      date: '2026-01-05',
      description: 'Permukaan dasar stockyard miring (1.9% drainase) sebelum penumpukan.',
      dem: demPad,
      gsdCm: 1.6,
      pointCount: 3_120_000,
      rmseZ: 0.021,
    },
    {
      id: 'STOCK_MAR',
      shortLabel: 'Survei Mar 2026',
      label: 'UAV Stockpile Audit — 15 Mar 2026',
      date: '2026-03-15',
      description: 'DSM hasil pemetaan drone RTK mencakup 3 stockpile utama (SP-01, SP-02, SP-03).',
      dem: demStockyard,
      gsdCm: 1.6,
      pointCount: 4_480_000,
      rmseZ: 0.024,
    },
  ];

  // Tight toe-line polygons encircling each stockpile
  const sp1Poly: Point2D[] = [
    { x: 18, y: 136 },
    { x: 26, y: 114 },
    { x: 52, y: 108 },
    { x: 75, y: 107 },
    { x: 108, y: 105 },
    { x: 129, y: 118 },
    { x: 130, y: 142 },
    { x: 110, y: 158 },
    { x: 74, y: 163 },
    { x: 38, y: 161 },
    { x: 22, y: 151 },
  ];

  const sp2Poly = buildEllipsePolygon(56, 50, 26.5, 26.5, 0, 22);

  const sp3Poly: Point2D[] = [
    { x: 102, y: 44 },
    { x: 110, y: 29 },
    { x: 134, y: 27 },
    { x: 153, y: 38 },
    { x: 162, y: 60 },
    { x: 156, y: 80 },
    { x: 138, y: 84 },
    { x: 123, y: 74 },
    { x: 114, y: 62 },
  ];

  const rois: PresetROI[] = [
    {
      id: 'sp01_coal',
      name: 'SP-01 · Coal ROM Windrow (Utara)',
      shortName: 'SP-01 Coal',
      description: 'Tumpukan batubara memanjang dengan crest ganda & bekas gali wheel loader di sisi selatan.',
      polygon: sp1Poly,
      defaultCommodityId: 'coal_bituminous',
      kind: 'stockpile',
    },
    {
      id: 'sp02_andesite',
      name: 'SP-02 · Crushed Andesite Cone (Barat Daya)',
      shortName: 'SP-02 Andesite',
      description: 'Stockpile kerucut radial-stacker (~36° angle of repose) untuk material agregat/split.',
      polygon: sp2Poly,
      defaultCommodityId: 'andesite',
      kind: 'stockpile',
    },
    {
      id: 'sp03_ore',
      name: 'SP-03 · High-Grade Blended Ore (Tenggara)',
      shortName: 'SP-03 Ore',
      description: 'Stockpile bentuk asimetris di sudut pad miring — ideal menguji TIN vs Lowest Point.',
      polygon: sp3Poly,
      defaultCommodityId: 'nickel_laterite',
      kind: 'stockpile',
    },
  ];

  const gcpCoords: [string, number, number, number][] = [
    ['GCP-S1', 16, 16, 1.1],
    ['GCP-S2', 164, 16, 1.4],
    ['GCP-S3', 164, 164, 1.2],
    ['GCP-S4', 16, 164, 1.3],
    ['GCP-S5', 92, 92, 1.5],
  ];

  const gcps: GCPMarker[] = gcpCoords.map(([id, x, y, residualCm]) => ({
    id,
    x,
    y,
    z: sampleBilinear(z, cols, rows, cellSize, x, y),
    residualCm,
  }));

  return {
    mode: 'stockpile',
    crs,
    epochs,
    rois,
    gcps,
    flightLines: buildUavFlightLines(width, height, maxZ + 28),
    defaultTransect: [
      { x: 22, y: 136 },
      { x: 126, y: 130 },
    ],
  };
}
