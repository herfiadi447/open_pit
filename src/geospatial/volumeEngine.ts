import {
  densifyPolygon,
  ensureCCW,
  evaluateTinSurface,
  fitBestPlane,
  pointInPolygon,
  sampleBilinear,
  triangulatePolygon,
} from './geometry';
import type {
  BasePlaneMethod,
  BasePlaneSummary,
  CommodityPreset,
  CRSInfo,
  CrossSectionResult,
  CrossSectionSample,
  DEMGrid,
  Point2D,
  Point3D,
  VolumeResult,
} from './types';

export const COMMODITY_PRESETS: CommodityPreset[] = [
  {
    id: 'overburden',
    name: 'Overburden (Claystone / Sandstone)',
    shortName: 'Overburden (OB)',
    inSituDensity: 2.15,
    looseDensity: 1.68,
    swellFactor: 1.28,
    truckCapacityLcm: 60,
    truckName: 'CAT 777E (60 LCM)',
  },
  {
    id: 'coal_bituminous',
    name: 'Bituminous Coal (ROM)',
    shortName: 'Batubara ROM',
    inSituDensity: 1.32,
    looseDensity: 0.92,
    swellFactor: 1.35,
    truckCapacityLcm: 42,
    truckName: 'Volvo A45G Coal (42 LCM)',
  },
  {
    id: 'nickel_laterite',
    name: 'Nickel Laterite (Limonite/Saprolite)',
    shortName: 'Nikel Laterit',
    inSituDensity: 1.75,
    looseDensity: 1.32,
    swellFactor: 1.3,
    truckCapacityLcm: 24,
    truckName: 'ADT 40t (24 LCM)',
  },
  {
    id: 'andesite',
    name: 'Crushed Andesite / Split Aggregate',
    shortName: 'Andesit / Split',
    inSituDensity: 2.65,
    looseDensity: 1.62,
    swellFactor: 1.45,
    truckCapacityLcm: 20,
    truckName: 'Dump Truck 10-Roda (20 LCM)',
  },
];

/**
 * Exact truncated triangular prism integration with analytical zero-plane splitting.
 * Returns separate non-negative cut (dz < 0) and fill (dz > 0) volumes for a single triangle.
 */
export function integrateTrianglePrism(
  dz0: number,
  dz1: number,
  dz2: number,
  areaTri: number,
): { cut: number; fill: number } {
  // Sort ascending: a <= b <= c
  let a = dz0;
  let b = dz1;
  let c = dz2;
  if (a > b) {
    const t = a;
    a = b;
    b = t;
  }
  if (b > c) {
    const t = b;
    b = c;
    c = t;
  }
  if (a > b) {
    const t = a;
    a = b;
    b = t;
  }

  if (a >= 0) {
    return { cut: 0, fill: (areaTri * (a + b + c)) / 3 };
  }
  if (c <= 0) {
    return { cut: (areaTri * -(a + b + c)) / 3, fill: 0 };
  }

  const net = (areaTri * (a + b + c)) / 3;
  if (b >= 0) {
    // 1 negative vertex (a), 2 non-negative vertices (b, c)
    const cut = (areaTri * (-a * -a * -a)) / (3 * (b - a) * (c - a));
    return { cut, fill: Math.max(0, net + cut) };
  }

  // 2 negative vertices (a, b), 1 positive vertex (c)
  const fill = (areaTri * (c * c * c)) / (3 * (c - a) * (c - b));
  return { cut: Math.max(0, fill - net), fill };
}

/**
 * Constructs a reference base elevation grid inside a stockpile toe-line polygon
 * using standard UAV photogrammetry industry methods.
 */
export function buildStockpileBaseSurface(
  dem: DEMGrid,
  polygon: Point2D[],
  method: BasePlaneMethod,
): {
  baseGrid: Float32Array;
  roiMask: Uint8Array;
  summary: BasePlaneSummary;
} {
  const { cols, rows, cellSize, z } = dem;
  const total = cols * rows;
  const baseGrid = new Float32Array(z); // outside ROI defaults to terrain surface
  const roiMask = new Uint8Array(total);

  const ccwPoly = ensureCCW(polygon);
  const densified = densifyPolygon(ccwPoly, Math.max(cellSize * 1.5, 2.0));

  // Sample ground toe-line elevations along the polygon perimeter
  const toeVertices: Point3D[] = densified.map((p) => ({
    x: p.x,
    y: p.y,
    z: sampleBilinear(z, cols, rows, cellSize, p.x, p.y),
  }));

  let minToeZ = Infinity;
  let maxToeZ = -Infinity;
  let sumToeZ = 0;
  for (let i = 0; i < toeVertices.length; i++) {
    const vz = toeVertices[i].z;
    if (vz < minToeZ) minToeZ = vz;
    if (vz > maxToeZ) maxToeZ = vz;
    sumToeZ += vz;
  }
  const meanToeZ = toeVertices.length > 0 ? sumToeZ / toeVertices.length : 0;

  let triangles: [number, number, number][] = [];
  let plane = { a: 0, b: 0, c: meanToeZ, slopeDeg: 0 };

  if (method === 'triangulated') {
    triangles = triangulatePolygon(densified);
    plane = fitBestPlane(toeVertices);
  } else if (method === 'best_fit') {
    plane = fitBestPlane(toeVertices);
  }

  // Bounding box acceleration for polygon rasterization
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of ccwPoly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const cStart = Math.max(0, Math.floor(minX / cellSize));
  const cEnd = Math.min(cols - 1, Math.ceil(maxX / cellSize));
  const rStart = Math.max(0, Math.floor(minY / cellSize));
  const rEnd = Math.min(rows - 1, Math.ceil(maxY / cellSize));

  for (let r = rStart; r <= rEnd; r++) {
    const py = r * cellSize;
    for (let c = cStart; c <= cEnd; c++) {
      const px = c * cellSize;
      if (!pointInPolygon(px, py, ccwPoly)) continue;

      const idx = r * cols + c;
      roiMask[idx] = 1;

      if (method === 'lowest_point') {
        baseGrid[idx] = minToeZ;
      } else if (method === 'average_perimeter') {
        baseGrid[idx] = meanToeZ;
      } else if (method === 'best_fit') {
        baseGrid[idx] = plane.a * px + plane.b * py + plane.c;
      } else {
        baseGrid[idx] = evaluateTinSurface(px, py, toeVertices, triangles);
      }
    }
  }

  return {
    baseGrid,
    roiMask,
    summary: {
      method,
      minToeZ,
      maxToeZ,
      meanToeZ,
      slopeDeg: method === 'lowest_point' || method === 'average_perimeter' ? 0 : plane.slopeDeg,
      planeCoeffs: method === 'best_fit' ? [plane.a, plane.b, plane.c] : undefined,
      triangleCount: method === 'triangulated' ? triangles.length : undefined,
    },
  };
}

/**
 * Builds a binary ROI mask for a DEM grid (all 1s if polygon is null/empty).
 */
export function buildRoiMask(dem: DEMGrid, polygon: Point2D[] | null): Uint8Array {
  const { cols, rows, cellSize } = dem;
  const mask = new Uint8Array(cols * rows);
  if (!polygon || polygon.length < 3) {
    mask.fill(1);
    return mask;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const cStart = Math.max(0, Math.floor(minX / cellSize));
  const cEnd = Math.min(cols - 1, Math.ceil(maxX / cellSize));
  const rStart = Math.max(0, Math.floor(minY / cellSize));
  const rEnd = Math.min(rows - 1, Math.ceil(maxY / cellSize));

  for (let r = rStart; r <= rEnd; r++) {
    const py = r * cellSize;
    for (let c = cStart; c <= cEnd; c++) {
      const px = c * cellSize;
      if (pointInPolygon(px, py, polygon)) {
        mask[r * cols + c] = 1;
      }
    }
  }
  return mask;
}

/**
 * Core dual-surface volumetric computation engine (DoD Grid + Dual-Triangle TIN Prism + 2D Simpson).
 * Applies Wheaton et al. (2010) Level-of-Detection (LoD) thresholding and RMSE error propagation.
 */
export function computeSurfaceVolume(params: {
  beforeDem: DEMGrid;
  afterDem: DEMGrid;
  baseOverride?: Float32Array;
  roiPolygon: Point2D[] | null;
  roiMaskOverride?: Uint8Array;
  basePlaneSummary?: BasePlaneSummary;
  lodThresholdM: number;
  rmseBeforeM: number;
  rmseAfterM: number;
}): VolumeResult {
  const {
    beforeDem,
    afterDem,
    baseOverride,
    roiPolygon,
    roiMaskOverride,
    basePlaneSummary,
    lodThresholdM,
    rmseBeforeM,
    rmseAfterM,
  } = params;

  const { cols, rows, cellSize } = afterDem;
  const total = cols * rows;
  const cellArea = cellSize * cellSize;
  const halfCellArea = cellArea * 0.5;

  const zBefore = baseOverride ?? beforeDem.z;
  const zAfter = afterDem.z;
  const roiMask = roiMaskOverride ?? buildRoiMask(afterDem, roiPolygon);
  const deltaGrid = new Float32Array(total);
  const filteredDelta = new Float32Array(total);

  let gridCutM3 = 0;
  let gridFillM3 = 0;
  let cutAreaM2 = 0;
  let fillAreaM2 = 0;
  let unchangedAreaM2 = 0;
  let maxCutDepthM = 0;
  let maxFillHeightM = 0;
  let sumDeltaZ = 0;
  let minElevM = Infinity;
  let maxElevM = -Infinity;
  let cellsEvaluated = 0;
  let cellsAboveLod = 0;

  let minRow = rows;
  let maxRow = -1;
  let minCol = cols;
  let maxCol = -1;

  // 1. Grid Cell Center-Point DoD Pass
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!roiMask[idx]) continue;

      if (r < minRow) minRow = r;
      if (r > maxRow) maxRow = r;
      if (c < minCol) minCol = c;
      if (c > maxCol) maxCol = c;

      cellsEvaluated++;
      const za = zAfter[idx];
      if (za < minElevM) minElevM = za;
      if (za > maxElevM) maxElevM = za;

      const dz = za - zBefore[idx];
      deltaGrid[idx] = dz;
      sumDeltaZ += dz;

      if (Math.abs(dz) < lodThresholdM) {
        unchangedAreaM2 += cellArea;
        filteredDelta[idx] = 0;
      } else {
        cellsAboveLod++;
        filteredDelta[idx] = dz;
        if (dz < 0) {
          const depth = -dz;
          gridCutM3 += depth * cellArea;
          cutAreaM2 += cellArea;
          if (depth > maxCutDepthM) maxCutDepthM = depth;
        } else {
          gridFillM3 += dz * cellArea;
          fillAreaM2 += cellArea;
          if (dz > maxFillHeightM) maxFillHeightM = dz;
        }
      }
    }
  }

  // 2. Dual-Triangle TIN Prism Pass with exact zero-plane clipping
  // Each quad (r, c)-(r, c+1)-(r+1, c+1)-(r+1, c) is decomposed into 2 triangles.
  let tinCutM3 = 0;
  let tinFillM3 = 0;

  if (cellsEvaluated > 0) {
    const r0Bound = Math.max(0, minRow);
    const r1Bound = Math.min(rows - 2, maxRow);
    const c0Bound = Math.max(0, minCol);
    const c1Bound = Math.min(cols - 2, maxCol);

    for (let r = r0Bound; r <= r1Bound; r++) {
      const rowA = r * cols;
      const rowB = (r + 1) * cols;
      for (let c = c0Bound; c <= c1Bound; c++) {
        const i00 = rowA + c;
        const i10 = rowA + c + 1;
        const i01 = rowB + c;
        const i11 = rowB + c + 1;

        const m00 = roiMask[i00];
        const m10 = roiMask[i10];
        const m01 = roiMask[i01];
        const m11 = roiMask[i11];

        // Triangle 1: (00, 10, 11) — evaluate if majority (>=2) vertices lie inside ROI
        if (m00 + m10 + m11 >= 2) {
          const t1 = integrateTrianglePrism(
            filteredDelta[i00],
            filteredDelta[i10],
            filteredDelta[i11],
            halfCellArea,
          );
          tinCutM3 += t1.cut;
          tinFillM3 += t1.fill;
        }

        // Triangle 2: (00, 11, 01)
        if (m00 + m11 + m01 >= 2) {
          const t2 = integrateTrianglePrism(
            filteredDelta[i00],
            filteredDelta[i11],
            filteredDelta[i01],
            halfCellArea,
          );
          tinCutM3 += t2.cut;
          tinFillM3 += t2.fill;
        }
      }
    }
  }

  // 3. Composite Simpson's 1/3 2D Quadrature Cross-Check over ROI bounding subgrid
  let simpsonNetM3 = tinFillM3 - tinCutM3;
  if (cellsEvaluated > 9 && maxRow - minRow >= 2 && maxCol - minCol >= 2) {
    const nr = (maxRow - minRow) % 2 === 0 ? maxRow - minRow : maxRow - minRow - 1;
    const nc = (maxCol - minCol) % 2 === 0 ? maxCol - minCol : maxCol - minCol - 1;
    let sumS = 0;
    for (let dr = 0; dr <= nr; dr++) {
      const wr = dr === 0 || dr === nr ? 1 : dr % 2 === 1 ? 4 : 2;
      const rIdx = (minRow + dr) * cols;
      for (let dc = 0; dc <= nc; dc++) {
        const wc = dc === 0 || dc === nc ? 1 : dc % 2 === 1 ? 4 : 2;
        sumS += wr * wc * filteredDelta[rIdx + minCol + dc];
      }
    }
    simpsonNetM3 = (cellArea / 9) * sumS;
  }

  // Primary reported numbers use exact TIN Triangular Prism integration
  const cutVolumeM3 = tinCutM3;
  const fillVolumeM3 = tinFillM3;
  const netVolumeM3 = fillVolumeM3 - cutVolumeM3;
  const totalMovedM3 = cutVolumeM3 + fillVolumeM3;

  const gridMoved = gridCutM3 + gridFillM3;
  const denomMoved = Math.max(totalMovedM3, gridMoved, 1);
  const methodDiscrepancyPct =
    totalMovedM3 > 0 || gridMoved > 0
      ? (Math.abs(totalMovedM3 - gridMoved) / denomMoved) * 100
      : 0;

  // Error propagation (Wheaton et al. 2010):
  // Propagated DoD vertical uncertainty sigma_dz = sqrt(rmse1^2 + rmse2^2)
  const rmseDoD = Math.hypot(rmseBeforeM, rmseAfterM);
  const activeAreaM2 = cutAreaM2 + fillAreaM2;
  const uncertaintyRandomM3 = Math.sqrt(Math.max(0, cellsAboveLod)) * cellArea * rmseDoD;
  const uncertaintySystematicM3 = activeAreaM2 * rmseDoD;

  return {
    cutVolumeM3,
    fillVolumeM3,
    netVolumeM3,
    totalMovedM3,
    gridCutM3,
    gridFillM3,
    tinCutM3,
    tinFillM3,
    simpsonNetM3,
    methodDiscrepancyPct,
    uncertaintyRandomM3,
    uncertaintySystematicM3,
    planAreaM2: cellsEvaluated * cellArea,
    cutAreaM2,
    fillAreaM2,
    unchangedAreaM2,
    maxCutDepthM,
    maxFillHeightM,
    meanDeltaZM: cellsEvaluated > 0 ? sumDeltaZ / cellsEvaluated : 0,
    minElevM: Number.isFinite(minElevM) ? minElevM : 0,
    maxElevM: Number.isFinite(maxElevM) ? maxElevM : 0,
    cellsEvaluated,
    cellsAboveLod,
    basePlaneSummary,
    baseSurfaceGrid: zBefore,
    deltaGrid,
    roiMask,
  };
}

/**
 * Slices a high-resolution elevation profile along transect A -> B and integrates
 * 2D cross-sectional cut/fill areas (m²) via trapezoidal rule.
 */
export function computeCrossSection(params: {
  beforeGrid: Float32Array;
  afterDem: DEMGrid;
  start: Point2D;
  end: Point2D;
  crs: CRSInfo;
  roiPolygon: Point2D[] | null;
  sampleCount?: number;
}): CrossSectionResult {
  const { beforeGrid, afterDem, start, end, crs, roiPolygon, sampleCount = 140 } = params;
  const { cols, rows, cellSize, z: afterZ } = afterDem;
  const totalLengthM = Math.hypot(end.x - start.x, end.y - start.y);

  if (totalLengthM < 1e-3) {
    return {
      start,
      end,
      totalLengthM: 0,
      samples: [],
      cutAreaM2: 0,
      fillAreaM2: 0,
      netAreaM2: 0,
      maxSlopeDeg: 0,
      avgGradePct: 0,
    };
  }

  const samples: CrossSectionSample[] = [];
  for (let i = 0; i <= sampleCount; i++) {
    const t = i / sampleCount;
    const x = start.x + (end.x - start.x) * t;
    const y = start.y + (end.y - start.y) * t;
    const zBefore = sampleBilinear(beforeGrid, cols, rows, cellSize, x, y);
    const zAfter = sampleBilinear(afterZ, cols, rows, cellSize, x, y);
    const insideRoi = !roiPolygon || roiPolygon.length < 3 || pointInPolygon(x, y, roiPolygon);

    samples.push({
      distanceM: t * totalLengthM,
      x,
      y,
      easting: crs.originEasting + x,
      northing: crs.originNorthing + y,
      zBefore,
      zAfter,
      deltaZ: zAfter - zBefore,
      insideRoi,
    });
  }

  let cutAreaM2 = 0;
  let fillAreaM2 = 0;
  let maxSlopeDeg = 0;
  const stepDist = totalLengthM / sampleCount;

  for (let i = 0; i < samples.length - 1; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];

    const slopeDeg = (Math.atan(Math.abs(s1.zAfter - s0.zAfter) / stepDist) * 180) / Math.PI;
    if (slopeDeg > maxSlopeDeg) maxSlopeDeg = slopeDeg;

    const d0 = s0.deltaZ;
    const d1 = s1.deltaZ;

    if (d0 >= 0 && d1 >= 0) {
      fillAreaM2 += 0.5 * (d0 + d1) * stepDist;
    } else if (d0 <= 0 && d1 <= 0) {
      cutAreaM2 += 0.5 * (-d0 - d1) * stepDist;
    } else {
      // Exact zero crossing inside segment
      const tZero = Math.abs(d0) / (Math.abs(d0) + Math.abs(d1));
      const dLeft = stepDist * tZero;
      const dRight = stepDist * (1 - tZero);
      if (d0 > 0) {
        fillAreaM2 += 0.5 * d0 * dLeft;
        cutAreaM2 += 0.5 * -d1 * dRight;
      } else {
        cutAreaM2 += 0.5 * -d0 * dLeft;
        fillAreaM2 += 0.5 * d1 * dRight;
      }
    }
  }

  const startZ = samples[0].zAfter;
  const endZ = samples[samples.length - 1].zAfter;
  const avgGradePct = ((endZ - startZ) / totalLengthM) * 100;

  return {
    start,
    end,
    totalLengthM,
    samples,
    cutAreaM2,
    fillAreaM2,
    netAreaM2: fillAreaM2 - cutAreaM2,
    maxSlopeDeg,
    avgGradePct,
  };
}
