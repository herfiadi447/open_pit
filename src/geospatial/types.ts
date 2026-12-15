export type SurveyMode = 'open_pit' | 'stockpile';

export type BasePlaneMethod =
  | 'triangulated'
  | 'best_fit'
  | 'average_perimeter'
  | 'lowest_point';

export type RenderMode = 'dsm_mesh' | 'point_cloud' | 'dod_surface';

export type ColorRamp = 'ortho' | 'hypsometric' | 'dod' | 'slope';

export interface Point2D {
  x: number;
  y: number;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface CRSInfo {
  code: string;
  name: string;
  siteName: string;
  originEasting: number;
  originNorthing: number;
  droneModel: string;
  sensorSpec: string;
  flightAltitudeAglM: number;
  overlapFrontPct: number;
  overlapSidePct: number;
  gsdCm: number;
  verticalRmseM: number;
  horizontalRmseM: number;
  gcpCount: number;
}

/**
 * Material classes for realistic orthophoto-style terrain shading.
 * 0: vegetation/topsoil, 1: overburden clay/laterite, 2: exposed coal/ore seam,
 * 3: haul road gravel, 4: pit sump water, 5: waste dump fill,
 * 6: stockpile ore/coal, 7: compacted ROM pad
 */
export type MaterialClass = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface DEMGrid {
  cols: number;
  rows: number;
  cellSize: number;
  width: number;
  height: number;
  z: Float32Array;
  material: Uint8Array;
  minZ: number;
  maxZ: number;
}

export interface SurveyEpoch {
  id: string;
  shortLabel: string;
  label: string;
  date: string;
  description: string;
  dem: DEMGrid;
  gsdCm: number;
  pointCount: number;
  rmseZ: number;
}

export interface GCPMarker {
  id: string;
  x: number;
  y: number;
  z: number;
  residualCm: number;
}

export interface PresetROI {
  id: string;
  name: string;
  shortName: string;
  description: string;
  polygon: Point2D[];
  defaultCommodityId: string;
  kind: 'full' | 'pit' | 'dump' | 'stockpile';
}

export interface CommodityPreset {
  id: string;
  name: string;
  shortName: string;
  inSituDensity: number; // t/BCM
  looseDensity: number; // t/LCM (stockpile bulk density)
  swellFactor: number; // LCM / BCM
  truckCapacityLcm: number;
  truckName: string;
}

export interface BasePlaneSummary {
  method: BasePlaneMethod;
  minToeZ: number;
  maxToeZ: number;
  meanToeZ: number;
  slopeDeg: number;
  planeCoeffs?: [number, number, number]; // a*x + b*y + c
  triangleCount?: number;
}

export interface VolumeResult {
  cutVolumeM3: number;
  fillVolumeM3: number;
  netVolumeM3: number;
  totalMovedM3: number;
  gridCutM3: number;
  gridFillM3: number;
  tinCutM3: number;
  tinFillM3: number;
  simpsonNetM3: number;
  methodDiscrepancyPct: number;
  uncertaintyRandomM3: number;
  uncertaintySystematicM3: number;
  planAreaM2: number;
  cutAreaM2: number;
  fillAreaM2: number;
  unchangedAreaM2: number;
  maxCutDepthM: number;
  maxFillHeightM: number;
  meanDeltaZM: number;
  minElevM: number;
  maxElevM: number;
  cellsEvaluated: number;
  cellsAboveLod: number;
  basePlaneSummary?: BasePlaneSummary;
  baseSurfaceGrid: Float32Array;
  deltaGrid: Float32Array;
  roiMask: Uint8Array;
}

export interface CrossSectionSample {
  distanceM: number;
  x: number;
  y: number;
  easting: number;
  northing: number;
  zBefore: number;
  zAfter: number;
  deltaZ: number;
  insideRoi: boolean;
}

export interface CrossSectionResult {
  start: Point2D;
  end: Point2D;
  totalLengthM: number;
  samples: CrossSectionSample[];
  cutAreaM2: number;
  fillAreaM2: number;
  netAreaM2: number;
  maxSlopeDeg: number;
  avgGradePct: number;
}

export interface CursorReadout {
  x: number;
  y: number;
  easting: number;
  northing: number;
  zBefore: number;
  zAfter: number;
  deltaZ: number;
  slopeDeg: number;
  insideRoi: boolean;
}

export interface SiteDataset {
  mode: SurveyMode;
  crs: CRSInfo;
  epochs: SurveyEpoch[];
  rois: PresetROI[];
  gcps: GCPMarker[];
  flightLines: Point3D[][];
  defaultTransect: [Point2D, Point2D];
}
