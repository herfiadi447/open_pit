import { describe, expect, it } from 'vitest';
import { fitBestPlane, pointInPolygon, triangulatePolygon } from './geometry';
import { generateOpenPitDataset, generateStockpileDataset } from './terrainGenerator';
import type { DEMGrid, Point2D } from './types';
import {
  buildStockpileBaseSurface,
  computeCrossSection,
  computeSurfaceVolume,
  integrateTrianglePrism,
} from './volumeEngine';

function createFlatDem(cols: number, rows: number, cellSize: number, zFn: (x: number, y: number) => number): DEMGrid {
  const z = new Float32Array(cols * rows);
  const material = new Uint8Array(cols * rows);
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const val = zFn(c * cellSize, r * cellSize);
      z[r * cols + c] = val;
      if (val < minZ) minZ = val;
      if (val > maxZ) maxZ = val;
    }
  }
  return {
    cols,
    rows,
    cellSize,
    width: (cols - 1) * cellSize,
    height: (rows - 1) * cellSize,
    z,
    material,
    minZ,
    maxZ,
  };
}

describe('Geospatial Volume Engine — Analytical Verification', () => {
  it('computes exact zero-plane split prism volumes for mixed cut/fill triangles', () => {
    // 1 negative (-1), 2 positive (+1, +1) on unit area triangle -> cut = 1/12, fill = 5/12
    const res1 = integrateTrianglePrism(-1, 1, 1, 1);
    expect(res1.cut).toBeCloseTo(1 / 12, 8);
    expect(res1.fill).toBeCloseTo(5 / 12, 8);
    expect(res1.fill - res1.cut).toBeCloseTo(1 / 3, 8);

    // 2 negative (-1, -1), 1 positive (+1) -> fill = 1/12, cut = 5/12
    const res2 = integrateTrianglePrism(-1, -1, 1, 1);
    expect(res2.fill).toBeCloseTo(1 / 12, 8);
    expect(res2.cut).toBeCloseTo(5 / 12, 8);
    expect(res2.fill - res2.cut).toBeCloseTo(-1 / 3, 8);
  });

  it('recovers analytical circular cone stockpile volume on a sloped pad (<1.5% error)', () => {
    // Exact cone of radius R=20m, height H=12m sitting on a tilted pad z = 50 + 0.04x - 0.03y
    // Analytical volume V = (1/3) * pi * R^2 * H = 5026.548 m³
    const R = 20;
    const H = 12;
    const cx = 40;
    const cy = 40;
    const expectedVol = (Math.PI * R * R * H) / 3;

    const dem = createFlatDem(161, 161, 0.5, (x, y) => {
      const pad = 50 + 0.04 * x - 0.03 * y;
      const d = Math.hypot(x - cx, y - cy);
      const cone = d < R ? H * (1 - d / R) : 0;
      return pad + cone;
    });

    // Toe-line polygon encircling the cone just outside radius R
    const poly: Point2D[] = [];
    const segs = 32;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      poly.push({ x: cx + Math.cos(a) * (R + 0.8), y: cy + Math.sin(a) * (R + 0.8) });
    }

    const tinBase = buildStockpileBaseSurface(dem, poly, 'triangulated');
    const tinResult = computeSurfaceVolume({
      beforeDem: dem,
      afterDem: dem,
      baseOverride: tinBase.baseGrid,
      roiPolygon: poly,
      roiMaskOverride: tinBase.roiMask,
      basePlaneSummary: tinBase.summary,
      lodThresholdM: 0,
      rmseBeforeM: 0.02,
      rmseAfterM: 0.02,
    });

    const bestFitBase = buildStockpileBaseSurface(dem, poly, 'best_fit');
    const bestFitResult = computeSurfaceVolume({
      beforeDem: dem,
      afterDem: dem,
      baseOverride: bestFitBase.baseGrid,
      roiPolygon: poly,
      roiMaskOverride: bestFitBase.roiMask,
      basePlaneSummary: bestFitBase.summary,
      lodThresholdM: 0,
      rmseBeforeM: 0.02,
      rmseAfterM: 0.02,
    });

    const lowestBase = buildStockpileBaseSurface(dem, poly, 'lowest_point');
    const lowestResult = computeSurfaceVolume({
      beforeDem: dem,
      afterDem: dem,
      baseOverride: lowestBase.baseGrid,
      roiPolygon: poly,
      roiMaskOverride: lowestBase.roiMask,
      basePlaneSummary: lowestBase.summary,
      lodThresholdM: 0,
      rmseBeforeM: 0.02,
      rmseAfterM: 0.02,
    });

    const tinRelErr = Math.abs(tinResult.fillVolumeM3 - expectedVol) / expectedVol;
    const fitRelErr = Math.abs(bestFitResult.fillVolumeM3 - expectedVol) / expectedVol;

    expect(tinRelErr).toBeLessThan(0.015);
    expect(fitRelErr).toBeLessThan(0.015);
    // Lowest-point datum on a sloped pad MUST overestimate volume compared to true tilted base
    expect(lowestResult.fillVolumeM3).toBeGreaterThan(bestFitResult.fillVolumeM3 * 1.1);
  });

  it('fits exact least-squares plane coefficients and triangulates concave polygons', () => {
    const plane = fitBestPlane([
      { x: 0, y: 0, z: 10 },
      { x: 20, y: 0, z: 14 },
      { x: 20, y: 20, z: 12 },
      { x: 0, y: 20, z: 8 },
    ]);
    expect(plane.a).toBeCloseTo(0.2, 6);
    expect(plane.b).toBeCloseTo(-0.1, 6);
    expect(plane.c).toBeCloseTo(10, 6);

    // Concave L-shape polygon has 6 vertices -> exactly 4 triangles
    const lPoly: Point2D[] = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 4 },
      { x: 4, y: 4 },
      { x: 4, y: 10 },
      { x: 0, y: 10 },
    ];
    expect(triangulatePolygon(lPoly).length).toBe(4);
    expect(pointInPolygon(2, 2, lPoly)).toBe(true);
    expect(pointInPolygon(8, 8, lPoly)).toBe(false);
  });

  it('produces physically consistent cut/fill volumes and cross-sections on synthetic mine datasets', () => {
    const openPit = generateOpenPitDataset();
    const volPit = computeSurfaceVolume({
      beforeDem: openPit.epochs[0].dem,
      afterDem: openPit.epochs[2].dem,
      roiPolygon: openPit.rois[0].polygon,
      lodThresholdM: 0.1,
      rmseBeforeM: openPit.epochs[0].rmseZ,
      rmseAfterM: openPit.epochs[2].rmseZ,
    });

    expect(volPit.cutVolumeM3).toBeGreaterThan(50_000);
    expect(volPit.fillVolumeM3).toBeGreaterThan(20_000);
    expect(volPit.methodDiscrepancyPct).toBeLessThan(2.5);

    const profile = computeCrossSection({
      beforeGrid: openPit.epochs[0].dem.z,
      afterDem: openPit.epochs[2].dem,
      start: openPit.defaultTransect[0],
      end: openPit.defaultTransect[1],
      crs: openPit.crs,
      roiPolygon: openPit.rois[0].polygon,
    });
    expect(profile.samples.length).toBe(141);
    expect(profile.cutAreaM2).toBeGreaterThan(100);
    expect(profile.fillAreaM2).toBeGreaterThan(50);

    const stockyard = generateStockpileDataset();
    const sp1 = stockyard.rois[0];
    const baseSp1 = buildStockpileBaseSurface(stockyard.epochs[1].dem, sp1.polygon, 'triangulated');
    const volSp1 = computeSurfaceVolume({
      beforeDem: stockyard.epochs[1].dem,
      afterDem: stockyard.epochs[1].dem,
      baseOverride: baseSp1.baseGrid,
      roiPolygon: sp1.polygon,
      roiMaskOverride: baseSp1.roiMask,
      basePlaneSummary: baseSp1.summary,
      lodThresholdM: 0.05,
      rmseBeforeM: 0.024,
      rmseAfterM: 0.024,
    });
    expect(volSp1.fillVolumeM3).toBeGreaterThan(10_000);
    expect(volSp1.methodDiscrepancyPct).toBeLessThan(2.5);
  });
});
