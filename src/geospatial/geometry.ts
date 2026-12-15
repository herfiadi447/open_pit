import type { DEMGrid, Point2D, Point3D } from './types';

/** Ray-casting point-in-polygon test in 2D planar coordinates. */
export function pointInPolygon(px: number, py: number, polygon: Point2D[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;

  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersects =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Signed polygon area via Shoelace formula (>0 means CCW). */
export function signedPolygonArea(polygon: Point2D[]): number {
  const n = polygon.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

export function polygonArea(polygon: Point2D[]): number {
  return Math.abs(signedPolygonArea(polygon));
}

export function ensureCCW(polygon: Point2D[]): Point2D[] {
  return signedPolygonArea(polygon) < 0 ? [...polygon].reverse() : [...polygon];
}

/** Bilinear elevation interpolation on a regular DEM grid. */
export function sampleBilinear(
  zData: Float32Array,
  cols: number,
  rows: number,
  cellSize: number,
  x: number,
  y: number,
): number {
  const gx = Math.max(0, Math.min(cols - 1.00001, x / cellSize));
  const gy = Math.max(0, Math.min(rows - 1.00001, y / cellSize));
  const c0 = Math.floor(gx);
  const r0 = Math.floor(gy);
  const c1 = Math.min(cols - 1, c0 + 1);
  const r1 = Math.min(rows - 1, r0 + 1);
  const tx = gx - c0;
  const ty = gy - r0;

  const z00 = zData[r0 * cols + c0];
  const z10 = zData[r0 * cols + c1];
  const z01 = zData[r1 * cols + c0];
  const z11 = zData[r1 * cols + c1];

  const top = z00 + (z10 - z00) * tx;
  const bot = z01 + (z11 - z01) * tx;
  return top + (bot - top) * ty;
}

/** Densifies polygon edges so toe-line elevation sampling captures terrain curvature. */
export function densifyPolygon(polygon: Point2D[], maxSegmentLength: number): Point2D[] {
  const n = polygon.length;
  if (n < 3) return polygon;
  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(dist / maxSegmentLength));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      });
    }
  }
  return out;
}

function cross2D(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointInTriangle2D(
  px: number,
  py: number,
  a: Point2D,
  b: Point2D,
  c: Point2D,
): boolean {
  const c1 = cross2D(a.x, a.y, b.x, b.y, px, py);
  const c2 = cross2D(b.x, b.y, c.x, c.y, px, py);
  const c3 = cross2D(c.x, c.y, a.x, a.y, px, py);
  const hasNeg = c1 < -1e-9 || c2 < -1e-9 || c3 < -1e-9;
  const hasPos = c1 > 1e-9 || c2 > 1e-9 || c3 > 1e-9;
  return !(hasNeg && hasPos);
}

/**
 * Ear-clipping triangulation of a simple 2D polygon (CCW) into index triples.
 * Used to construct an exact constrained TIN base surface from toe-line vertices.
 */
export function triangulatePolygon(ccwPolygon: Point2D[]): [number, number, number][] {
  const n = ccwPolygon.length;
  if (n < 3) return [];
  if (n === 3) return [[0, 1, 2]];

  const indices: number[] = [];
  for (let i = 0; i < n; i++) indices.push(i);

  const triangles: [number, number, number][] = [];
  let guard = n * n;

  while (indices.length > 3 && guard-- > 0) {
    let earFound = false;
    const len = indices.length;

    for (let i = 0; i < len; i++) {
      const prevIdx = indices[(i - 1 + len) % len];
      const currIdx = indices[i];
      const nextIdx = indices[(i + 1) % len];

      const a = ccwPolygon[prevIdx];
      const b = ccwPolygon[currIdx];
      const c = ccwPolygon[nextIdx];

      // Convex vertex check (CCW)
      if (cross2D(a.x, a.y, b.x, b.y, c.x, c.y) <= 1e-9) continue;

      let containsOther = false;
      for (let j = 0; j < len; j++) {
        const testIdx = indices[j];
        if (testIdx === prevIdx || testIdx === currIdx || testIdx === nextIdx) continue;
        if (pointInTriangle2D(ccwPolygon[testIdx].x, ccwPolygon[testIdx].y, a, b, c)) {
          containsOther = true;
          break;
        }
      }

      if (!containsOther) {
        triangles.push([prevIdx, currIdx, nextIdx]);
        indices.splice(i, 1);
        earFound = true;
        break;
      }
    }

    if (!earFound) {
      // Degenerate/collinear vertex fallback: fan-clip safest convex corner
      triangles.push([indices[0], indices[1], indices[2]]);
      indices.splice(1, 1);
    }
  }

  if (indices.length === 3) {
    triangles.push([indices[0], indices[1], indices[2]]);
  }

  return triangles;
}

/**
 * Evaluates Z on a 3D triangulated TIN base surface via barycentric coordinates.
 * Falls back to inverse-distance weighting on boundary vertices if numerically outside due to FP tolerance.
 */
export function evaluateTinSurface(
  px: number,
  py: number,
  vertices: Point3D[],
  triangles: [number, number, number][],
): number {
  for (let t = 0; t < triangles.length; t++) {
    const [i0, i1, i2] = triangles[t];
    const a = vertices[i0];
    const b = vertices[i1];
    const c = vertices[i2];

    const denom = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    if (Math.abs(denom) < 1e-10) continue;

    const w1 = ((b.y - c.y) * (px - c.x) + (c.x - b.x) * (py - c.y)) / denom;
    const w2 = ((c.y - a.y) * (px - c.x) + (a.x - c.x) * (py - c.y)) / denom;
    const w3 = 1 - w1 - w2;

    if (w1 >= -1e-5 && w2 >= -1e-5 && w3 >= -1e-5) {
      return w1 * a.z + w2 * b.z + w3 * c.z;
    }
  }

  // Numerical edge fallback: IDW over perimeter vertices
  let wSum = 0;
  let zSum = 0;
  for (let i = 0; i < vertices.length; i++) {
    const dx = px - vertices[i].x;
    const dy = py - vertices[i].y;
    const d2 = dx * dx + dy * dy;
    if (d2 < 1e-9) return vertices[i].z;
    const w = 1 / d2;
    wSum += w;
    zSum += w * vertices[i].z;
  }
  return wSum > 0 ? zSum / wSum : 0;
}

/**
 * Ordinary Least Squares best-fit plane z = a*x + b*y + c via 3x3 normal equations.
 * Coordinates are centered around the centroid first to preserve conditioning with large UTM-scale numbers.
 */
export function fitBestPlane(points: Point3D[]): {
  a: number;
  b: number;
  c: number;
  slopeDeg: number;
} {
  const n = points.length;
  if (n === 0) return { a: 0, b: 0, c: 0, slopeDeg: 0 };
  if (n < 3) {
    const avg = points.reduce((s, p) => s + p.z, 0) / n;
    return { a: 0, b: 0, c: avg, slopeDeg: 0 };
  }

  let mx = 0;
  let my = 0;
  let mz = 0;
  for (let i = 0; i < n; i++) {
    mx += points[i].x;
    my += points[i].y;
    mz += points[i].z;
  }
  mx /= n;
  my /= n;
  mz /= n;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let sxz = 0;
  let syz = 0;

  for (let i = 0; i < n; i++) {
    const dx = points[i].x - mx;
    const dy = points[i].y - my;
    const dz = points[i].z - mz;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
    sxz += dx * dz;
    syz += dy * dz;
  }

  const det = sxx * syy - sxy * sxy;
  if (Math.abs(det) < 1e-10) {
    return { a: 0, b: 0, c: mz, slopeDeg: 0 };
  }

  const a = (syy * sxz - sxy * syz) / det;
  const b = (sxx * syz - sxy * sxz) / det;
  const c = mz - a * mx - b * my;
  const slopeDeg = (Math.atan(Math.hypot(a, b)) * 180) / Math.PI;

  return { a, b, c, slopeDeg };
}

/**
 * Computes topographic slope (degrees) using Horn's 3x3 weighted finite-difference kernel
 * (the exact algorithm implemented in GDAL gdaldem slope / QGIS Slope).
 */
export function computeSlopeGrid(dem: DEMGrid): Float32Array {
  const { cols, rows, cellSize, z } = dem;
  const slopes = new Float32Array(cols * rows);
  const inv8Cell = 1 / (8 * cellSize);
  const radToDeg = 180 / Math.PI;

  for (let r = 0; r < rows; r++) {
    const rPrev = Math.max(0, r - 1);
    const rNext = Math.min(rows - 1, r + 1);
    for (let c = 0; c < cols; c++) {
      const cPrev = Math.max(0, c - 1);
      const cNext = Math.min(cols - 1, c + 1);

      const a = z[rPrev * cols + cPrev];
      const b = z[rPrev * cols + c];
      const cc = z[rPrev * cols + cNext];
      const d = z[r * cols + cPrev];
      const f = z[r * cols + cNext];
      const g = z[rNext * cols + cPrev];
      const h = z[rNext * cols + c];
      const i = z[rNext * cols + cNext];

      const dzdx = (cc + 2 * f + i - (a + 2 * d + g)) * inv8Cell;
      const dzdy = (g + 2 * h + i - (a + 2 * b + cc)) * inv8Cell;
      slopes[r * cols + c] = Math.atan(Math.hypot(dzdx, dzdy)) * radToDeg;
    }
  }
  return slopes;
}

export interface ContourSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  elevation: number;
  isMajor: boolean;
}

/**
 * Marching Squares isoline extraction for crisp 3D draped topographic contours.
 */
export function generateContours(
  dem: DEMGrid,
  intervalM: number,
  majorEvery = 5,
): ContourSegment[] {
  const { cols, rows, cellSize, z, minZ, maxZ } = dem;
  const segments: ContourSegment[] = [];
  const startLevel = Math.ceil(minZ / intervalM) * intervalM;
  const endLevel = Math.floor(maxZ / intervalM) * intervalM;

  const interp = (v1: number, v2: number, level: number): number => {
    const dv = v2 - v1;
    if (Math.abs(dv) < 1e-8) return 0.5;
    return (level - v1) / dv;
  };

  for (let level = startLevel; level <= endLevel + 1e-6; level += intervalM) {
    const roundedLevel = Math.round(level * 1000) / 1000;
    const stepIndex = Math.round(roundedLevel / intervalM);
    const isMajor = stepIndex % majorEvery === 0;

    for (let r = 0; r < rows - 1; r++) {
      const y0 = r * cellSize;
      const y1 = (r + 1) * cellSize;
      const row0 = r * cols;
      const row1 = (r + 1) * cols;

      for (let c = 0; c < cols - 1; c++) {
        const z00 = z[row0 + c];
        const z10 = z[row0 + c + 1];
        const z11 = z[row1 + c + 1];
        const z01 = z[row1 + c];

        const mask =
          (z00 >= roundedLevel ? 1 : 0) |
          (z10 >= roundedLevel ? 2 : 0) |
          (z11 >= roundedLevel ? 4 : 0) |
          (z01 >= roundedLevel ? 8 : 0);

        if (mask === 0 || mask === 15) continue;

        const x0 = c * cellSize;
        const x1 = (c + 1) * cellSize;

        // Edge mid-crossings: 0=bottom(00-10), 1=right(10-11), 2=top(01-11), 3=left(00-01)
        const e0x = x0 + interp(z00, z10, roundedLevel) * cellSize;
        const e1y = y0 + interp(z10, z11, roundedLevel) * cellSize;
        const e2x = x0 + interp(z01, z11, roundedLevel) * cellSize;
        const e3y = y0 + interp(z00, z01, roundedLevel) * cellSize;

        const pushSeg = (ax: number, ay: number, bx: number, by: number) => {
          segments.push({
            x1: ax,
            y1: ay,
            x2: bx,
            y2: by,
            elevation: roundedLevel,
            isMajor,
          });
        };

        switch (mask) {
          case 1:
          case 14:
            pushSeg(e0x, y0, x0, e3y);
            break;
          case 2:
          case 13:
            pushSeg(e0x, y0, x1, e1y);
            break;
          case 3:
          case 12:
            pushSeg(x0, e3y, x1, e1y);
            break;
          case 4:
          case 11:
            pushSeg(x1, e1y, e2x, y1);
            break;
          case 5: {
            const center = 0.25 * (z00 + z10 + z11 + z01);
            if (center >= roundedLevel) {
              pushSeg(e0x, y0, x1, e1y);
              pushSeg(x0, e3y, e2x, y1);
            } else {
              pushSeg(e0x, y0, x0, e3y);
              pushSeg(x1, e1y, e2x, y1);
            }
            break;
          }
          case 6:
          case 9:
            pushSeg(e0x, y0, e2x, y1);
            break;
          case 7:
          case 8:
            pushSeg(x0, e3y, e2x, y1);
            break;
          case 10: {
            const center = 0.25 * (z00 + z10 + z11 + z01);
            if (center >= roundedLevel) {
              pushSeg(e0x, y0, x0, e3y);
              pushSeg(x1, e1y, e2x, y1);
            } else {
              pushSeg(e0x, y0, x1, e1y);
              pushSeg(x0, e3y, e2x, y1);
            }
            break;
          }
        }
      }
    }
  }

  return segments;
}
