import type { CommodityPreset, CRSInfo, SurveyMode, VolumeResult } from './types';

export function downloadSurveyCsvReport(params: {
  mode: SurveyMode;
  crs: CRSInfo;
  roiName: string;
  comparisonLabel: string;
  volume: VolumeResult;
  commodity: CommodityPreset;
  densityUsed: number;
  swellFactor: number;
  lodThresholdM: number;
}): void {
  const {
    mode,
    crs,
    roiName,
    comparisonLabel,
    volume,
    commodity,
    densityUsed,
    swellFactor,
    lodThresholdM,
  } = params;

  const primaryVolume = mode === 'stockpile' ? volume.fillVolumeM3 : volume.cutVolumeM3;
  const tonnage =
    mode === 'stockpile'
      ? volume.fillVolumeM3 * densityUsed
      : volume.cutVolumeM3 * densityUsed;
  const looseVolume =
    mode === 'stockpile' ? volume.fillVolumeM3 : volume.cutVolumeM3 * swellFactor;
  const truckTrips = Math.ceil(looseVolume / Math.max(1, commodity.truckCapacityLcm));

  const rows: [string, string, string][] = [
    ['Parameter', 'Value', 'Unit / Notes'],
    ['Report Generated (ISO)', new Date().toISOString(), 'TerraVol UAV Survey'],
    ['Site Name', crs.siteName, 'Simulated UAV Photogrammetry'],
    ['Coordinate System', `${crs.code} - ${crs.name}`, 'Projected Metric'],
    ['UAV Platform', crs.droneModel, `GSD ${crs.gsdCm} cm/px`],
    ['Survey Mode', mode === 'open_pit' ? 'Open-Pit Cut & Fill (DoD)' : 'Stockpile TIN Volumetric', ''],
    ['Analysis Scope', comparisonLabel, ''],
    ['Active ROI', roiName, ''],
    ['LoD Noise Threshold', lodThresholdM.toFixed(2), 'm'],
    ['Plan Area Evaluated', volume.planAreaM2.toFixed(1), 'm2'],
    ['TIN Prism Cut Volume', volume.tinCutM3.toFixed(2), 'm3 (BCM in Open-Pit)'],
    ['TIN Prism Fill Volume', volume.tinFillM3.toFixed(2), 'm3 (LCM in Stockpile)'],
    ['Net Volume (Fill - Cut)', volume.netVolumeM3.toFixed(2), 'm3'],
    ['Grid DoD Cut Volume', volume.gridCutM3.toFixed(2), 'm3 (Cross-check)'],
    ['Grid DoD Fill Volume', volume.gridFillM3.toFixed(2), 'm3 (Cross-check)'],
    ['Simpson 2D Net Volume', volume.simpsonNetM3.toFixed(2), 'm3 (Cross-check)'],
    ['TIN vs Grid Discrepancy', volume.methodDiscrepancyPct.toFixed(3), '%'],
    ['Random Uncertainty (1-sigma)', volume.uncertaintyRandomM3.toFixed(2), 'm3'],
    ['Systematic Bias Bound', volume.uncertaintySystematicM3.toFixed(2), 'm3'],
    ['Max Cut Depth', volume.maxCutDepthM.toFixed(2), 'm'],
    ['Max Fill / Pile Height', volume.maxFillHeightM.toFixed(2), 'm'],
    ['Commodity', commodity.name, ''],
    ['Density Applied', densityUsed.toFixed(2), mode === 'stockpile' ? 't/LCM (Bulk)' : 't/BCM (In-Situ)'],
    ['Swell Factor', swellFactor.toFixed(2), 'LCM/BCM'],
    ['Primary Volume Reported', primaryVolume.toFixed(2), mode === 'stockpile' ? 'LCM' : 'BCM'],
    ['Equivalent Loose Volume', looseVolume.toFixed(2), 'LCM'],
    ['Estimated Tonnage', tonnage.toFixed(1), 'metric tons'],
    ['Estimated Haul Trips', String(truckTrips), commodity.truckName],
  ];

  if (volume.basePlaneSummary) {
    rows.push(
      ['Stockpile Base Method', volume.basePlaneSummary.method, ''],
      ['Base Toe Min Elevation', volume.basePlaneSummary.minToeZ.toFixed(2), 'm ASL'],
      ['Base Toe Max Elevation', volume.basePlaneSummary.maxToeZ.toFixed(2), 'm ASL'],
      ['Base Plane Tilt Slope', volume.basePlaneSummary.slopeDeg.toFixed(2), 'deg'],
    );
  }

  const csv = rows
    .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    .join('\n');

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `terravol-${mode}-report-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
