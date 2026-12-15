import { useMemo, useState } from 'react';
import {
  BookOpen,
  Box,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  Grid3X3,
  Layers,
  Map as MapIcon,
  Mountain,
  Plane,
  RotateCcw,
  Sparkles,
  Truck,
} from 'lucide-react';
import { CrossSectionChart } from './components/CrossSectionChart';
import { MethodologyModal } from './components/MethodologyModal';
import { PlanimetricMap } from './components/PlanimetricMap';
import { type CameraPreset, Viewport3D } from './components/Viewport3D';
import { computeSlopeGrid } from './geospatial/geometry';
import { downloadSurveyCsvReport } from './geospatial/reportExport';
import { generateOpenPitDataset, generateStockpileDataset } from './geospatial/terrainGenerator';
import type {
  BasePlaneMethod,
  ColorRamp,
  CursorReadout,
  Point2D,
  RenderMode,
  SurveyMode,
} from './geospatial/types';
import {
  buildStockpileBaseSurface,
  COMMODITY_PRESETS,
  computeCrossSection,
  computeSurfaceVolume,
} from './geospatial/volumeEngine';

const fmtInt = (n: number) =>
  new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 }).format(Math.round(n));

const fmtDec = (n: number, d = 1) =>
  new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  }).format(n);

const BASE_METHOD_LABELS: Record<BasePlaneMethod, { label: string; hint: string }> = {
  triangulated: {
    label: 'Triangulated TIN',
    hint: 'Bidang dasar 3D diinterpolasi dari segitiga batas toe-line (standar Pix4D / DroneDeploy).',
  },
  best_fit: {
    label: 'Best-Fit Plane',
    hint: 'Regresi bidang miring OLS terhadap seluruh elevasi batas toe-line (ideal untuk pad miring).',
  },
  average_perimeter: {
    label: 'Avg Perimeter',
    hint: 'Bidang datum datar pada rata-rata elevasi perimeter toe-line.',
  },
  lowest_point: {
    label: 'Lowest Point',
    hint: 'Datum datar pada elevasi terendah toe-line (cenderung overestimasi pada lahan miring).',
  },
};

export function App() {
  // Deterministically generate both site datasets once (memoized)
  const datasets = useMemo(
    () => ({
      open_pit: generateOpenPitDataset(),
      stockpile: generateStockpileDataset(),
    }),
    [],
  );

  // Core Survey State
  const [mode, setMode] = useState<SurveyMode>('open_pit');
  const [beforeEpochIdx, setBeforeEpochIdx] = useState<number>(0);
  const [afterEpochIdx, setAfterEpochIdx] = useState<number>(2);
  const [selectedRoiId, setSelectedRoiId] = useState<string>('full_block');
  const [customPolygon, setCustomPolygon] = useState<Point2D[] | null>(null);
  const [baseMethod, setBaseMethod] = useState<BasePlaneMethod>('triangulated');
  const [lodThresholdM, setLodThresholdM] = useState<number>(0.1);

  // Material & Haulage Parameters
  const [commodityId, setCommodityId] = useState<string>('overburden');
  const [customDensity, setCustomDensity] = useState<number | null>(null);
  const [customSwell, setCustomSwell] = useState<number | null>(null);

  // 3D Viewport Controls
  const [renderMode, setRenderMode] = useState<RenderMode>('dsm_mesh');
  const [colorRamp, setColorRamp] = useState<ColorRamp>('ortho');
  const [zExaggeration, setZExaggeration] = useState<number>(1.35);
  const [pointSize, setPointSize] = useState<number>(1.7);
  const [showContours, setShowContours] = useState<boolean>(true);
  const [showWireframe, setShowWireframe] = useState<boolean>(false);
  const [showReferenceSurface, setShowReferenceSurface] = useState<boolean>(false);
  const [showUavPlan, setShowUavPlan] = useState<boolean>(false);
  const [cameraSignal, setCameraSignal] = useState<{ preset: CameraPreset; seq: number }>({
    preset: 'iso',
    seq: 0,
  });

  // Transect, Cursor & Drawers
  const [transect, setTransect] = useState<[Point2D, Point2D]>(
    datasets.open_pit.defaultTransect,
  );
  const [cursorReadout, setCursorReadout] = useState<CursorReadout | null>(null);
  const [profileOpen, setProfileOpen] = useState<boolean>(true);
  const [methodologyOpen, setMethodologyOpen] = useState<boolean>(false);

  const activeDataset = datasets[mode];
  const beforeEpoch =
    mode === 'open_pit'
      ? activeDataset.epochs[Math.min(beforeEpochIdx, activeDataset.epochs.length - 1)]
      : activeDataset.epochs[0];
  const afterEpoch =
    mode === 'open_pit'
      ? activeDataset.epochs[Math.min(afterEpochIdx, activeDataset.epochs.length - 1)]
      : activeDataset.epochs[1];

  const activePresetRoi =
    activeDataset.rois.find((r) => r.id === selectedRoiId) ?? activeDataset.rois[0];
  const activeRoiPolygon = customPolygon ?? activePresetRoi.polygon;
  const activeRoiName = customPolygon
    ? `Poligon Kustom (${customPolygon.length} titik)`
    : activePresetRoi.name;

  const activeCommodity =
    COMMODITY_PRESETS.find((c) => c.id === commodityId) ?? COMMODITY_PRESETS[0];
  const effectiveDensity =
    customDensity ??
    (mode === 'stockpile' ? activeCommodity.looseDensity : activeCommodity.inSituDensity);
  const effectiveSwell = customSwell ?? activeCommodity.swellFactor;

  // Handle mode switching cleanly with sensible defaults
  const handleModeSwitch = (nextMode: SurveyMode) => {
    if (nextMode === mode) return;
    const ds = datasets[nextMode];
    setMode(nextMode);
    setCustomPolygon(null);
    setSelectedRoiId(ds.rois[0].id);
    setCommodityId(ds.rois[0].defaultCommodityId);
    setCustomDensity(null);
    setCustomSwell(null);
    setTransect(ds.defaultTransect);
    setLodThresholdM(nextMode === 'stockpile' ? 0.05 : 0.1);
    setShowReferenceSurface(nextMode === 'stockpile');
    setCameraSignal((s) => ({ preset: 'iso', seq: s.seq + 1 }));
  };

  const handleSelectPresetRoi = (roiId: string) => {
    const found = activeDataset.rois.find((r) => r.id === roiId);
    if (!found) return;
    setSelectedRoiId(roiId);
    setCustomPolygon(null);
    setCommodityId(found.defaultCommodityId);
    setCustomDensity(null);
    setCustomSwell(null);

    // Recenter cross-section across selected stockpile for instant visual inspection
    if (mode === 'stockpile' && found.polygon.length >= 3) {
      let minX = Infinity;
      let maxX = -Infinity;
      let sumY = 0;
      for (const p of found.polygon) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        sumY += p.y;
      }
      const midY = sumY / found.polygon.length;
      setTransect([
        { x: Math.max(4, minX - 4), y: midY },
        { x: Math.min(afterEpoch.dem.width - 4, maxX + 4), y: midY },
      ]);
    }
  };

  // Precompute Horn 3x3 topographic slope grid for current DSM
  const slopeGrid = useMemo(() => computeSlopeGrid(afterEpoch.dem), [afterEpoch.dem]);

  // Core volumetric calculation (Open-Pit DoD vs Stockpile Base Surface TIN)
  const volumeResult = useMemo(() => {
    if (mode === 'stockpile') {
      const base = buildStockpileBaseSurface(afterEpoch.dem, activeRoiPolygon, baseMethod);
      return computeSurfaceVolume({
        beforeDem: afterEpoch.dem,
        afterDem: afterEpoch.dem,
        baseOverride: base.baseGrid,
        roiPolygon: activeRoiPolygon,
        roiMaskOverride: base.roiMask,
        basePlaneSummary: base.summary,
        lodThresholdM,
        rmseBeforeM: afterEpoch.rmseZ,
        rmseAfterM: afterEpoch.rmseZ,
      });
    }

    return computeSurfaceVolume({
      beforeDem: beforeEpoch.dem,
      afterDem: afterEpoch.dem,
      roiPolygon: activeRoiPolygon,
      lodThresholdM,
      rmseBeforeM: beforeEpoch.rmseZ,
      rmseAfterM: afterEpoch.rmseZ,
    });
  }, [mode, beforeEpoch, afterEpoch, activeRoiPolygon, baseMethod, lodThresholdM]);

  // Quick comparison across all 4 stockpile base methods when in Stockpile mode
  const stockpileBaseComparison = useMemo(() => {
    if (mode !== 'stockpile') return null;
    const methods: BasePlaneMethod[] = [
      'triangulated',
      'best_fit',
      'average_perimeter',
      'lowest_point',
    ];
    return methods.map((m) => {
      const base = buildStockpileBaseSurface(afterEpoch.dem, activeRoiPolygon, m);
      const res = computeSurfaceVolume({
        beforeDem: afterEpoch.dem,
        afterDem: afterEpoch.dem,
        baseOverride: base.baseGrid,
        roiPolygon: activeRoiPolygon,
        roiMaskOverride: base.roiMask,
        basePlaneSummary: base.summary,
        lodThresholdM,
        rmseBeforeM: afterEpoch.rmseZ,
        rmseAfterM: afterEpoch.rmseZ,
      });
      return { method: m, volumeM3: res.fillVolumeM3, slopeDeg: base.summary.slopeDeg };
    });
  }, [mode, afterEpoch, activeRoiPolygon, lodThresholdM]);

  // Live Cross-Section Profile A -> B
  const crossSection = useMemo(
    () =>
      computeCrossSection({
        beforeGrid: volumeResult.baseSurfaceGrid,
        afterDem: afterEpoch.dem,
        start: transect[0],
        end: transect[1],
        crs: activeDataset.crs,
        roiPolygon: activeRoiPolygon,
      }),
    [volumeResult.baseSurfaceGrid, afterEpoch.dem, transect, activeDataset.crs, activeRoiPolygon],
  );

  // Derived mining engineering metrics (BCM, LCM, Tonnage, Haul Trucks)
  const engineeringMetrics = useMemo(() => {
    if (mode === 'stockpile') {
      const lcm = volumeResult.fillVolumeM3;
      const bcmEq = lcm / Math.max(0.5, effectiveSwell);
      const tonnage = lcm * effectiveDensity;
      const trips = Math.ceil(lcm / Math.max(1, activeCommodity.truckCapacityLcm));
      return { bcm: bcmEq, lcm, tonnage, trips };
    }
    const bcm = volumeResult.cutVolumeM3;
    const lcm = bcm * effectiveSwell;
    const tonnage = bcm * effectiveDensity;
    const trips = Math.ceil(lcm / Math.max(1, activeCommodity.truckCapacityLcm));
    return { bcm, lcm, tonnage, trips };
  }, [mode, volumeResult, effectiveDensity, effectiveSwell, activeCommodity.truckCapacityLcm]);

  const effectiveLegendRamp: ColorRamp = renderMode === 'dod_surface' ? 'dod' : colorRamp;
  const maxAbsDelta = Math.max(1.5, volumeResult.maxCutDepthM, volumeResult.maxFillHeightM);

  const handleExportReport = () => {
    downloadSurveyCsvReport({
      mode,
      crs: activeDataset.crs,
      roiName: activeRoiName,
      comparisonLabel:
        mode === 'open_pit'
          ? `${beforeEpoch.shortLabel} -> ${afterEpoch.shortLabel}`
          : `${afterEpoch.shortLabel} (${BASE_METHOD_LABELS[baseMethod].label})`,
      volume: volumeResult,
      commodity: activeCommodity,
      densityUsed: effectiveDensity,
      swellFactor: effectiveSwell,
      lodThresholdM,
    });
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#121619] text-[#E9EDF0] lg:h-screen lg:overflow-hidden">
      {/* Top Instrument Navigation Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#2E3942] bg-[#161C21] px-4 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded border border-[#D9A036]/50 bg-[#D9A036]/15 text-[#F0B43C]">
            <Mountain className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-[#E9EDF0]">
                TerraVol
              </h1>
              <span className="rounded bg-[#222B33] px-1.5 py-0.5 font-mono text-[10px] text-[#D9A036]">
                UAV Volumetric Survey
              </span>
            </div>
            <p className="text-[11px] text-[#8D9BA6]">
              {activeDataset.crs.siteName} · {activeDataset.crs.code} · GSD{' '}
              {activeDataset.crs.gsdCm.toFixed(1)} cm/px
            </p>
          </div>
        </div>

        {/* Dual Mode Switcher */}
        <nav
          aria-label="Mode survei tambang"
          className="flex items-center rounded border border-[#2E3942] bg-[#111518] p-0.5"
        >
          <button
            type="button"
            onClick={() => handleModeSwitch('open_pit')}
            className={`flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === 'open_pit'
                ? 'bg-[#25313A] text-[#E9EDF0] shadow-xs'
                : 'text-[#8D9BA6] hover:text-[#E9EDF0]'
            }`}
          >
            <Layers className="h-3.5 w-3.5 text-[#E05A47]" />
            Open-Pit Cut &amp; Fill (DoD)
          </button>
          <button
            type="button"
            onClick={() => handleModeSwitch('stockpile')}
            className={`flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === 'stockpile'
                ? 'bg-[#25313A] text-[#E9EDF0] shadow-xs'
                : 'text-[#8D9BA6] hover:text-[#E9EDF0]'
            }`}
          >
            <Box className="h-3.5 w-3.5 text-[#2EA89C]" />
            Stockpile TIN Inventory
          </button>
        </nav>

        {/* Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportReport}
            className="flex items-center gap-1.5 rounded border border-[#2E3942] bg-[#1D252C] px-2.5 py-1.5 text-xs font-medium text-[#CBD4DC] transition-colors hover:bg-[#27323B] hover:text-[#E9EDF0]"
          >
            <Download className="h-3.5 w-3.5 text-[#2EA89C]" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => setMethodologyOpen(true)}
            className="flex items-center gap-1.5 rounded border border-[#D9A036]/40 bg-[#D9A036]/12 px-2.5 py-1.5 text-xs font-medium text-[#F5D384] transition-colors hover:bg-[#D9A036]/20"
          >
            <BookOpen className="h-3.5 w-3.5" />
            Metodologi &amp; QA/QC
          </button>
        </div>
      </header>

      {/* Main Split Workstation */}
      <div className="flex flex-1 flex-col lg:min-h-0 lg:flex-row">
        {/* Left/Center: 3D Viewport + Collapsible Bottom Cross-Section */}
        <main className="flex flex-1 flex-col lg:min-h-0">
          <div className="relative h-[520px] shrink-0 lg:h-auto lg:min-h-[340px] lg:flex-1">
            <Viewport3D
              mode={mode}
              crs={activeDataset.crs}
              afterDem={afterEpoch.dem}
              slopeGrid={slopeGrid}
              volumeResult={volumeResult}
              roiPolygon={activeRoiPolygon}
              transect={transect}
              gcps={activeDataset.gcps}
              flightLines={activeDataset.flightLines}
              renderMode={renderMode}
              colorRamp={colorRamp}
              zExaggeration={zExaggeration}
              lodThresholdM={lodThresholdM}
              pointSize={pointSize}
              showContours={showContours}
              showWireframe={showWireframe}
              showReferenceSurface={showReferenceSurface}
              showUavPlan={showUavPlan}
              cameraPresetSignal={cameraSignal}
              onCursorMove={setCursorReadout}
            />

            {/* Floating Top-Left 3D Viewport Controls */}
            <div className="pointer-events-auto absolute top-3 left-3 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2">
              {/* Render Mode Selector */}
              <div className="flex items-center rounded border border-[#2E3942] bg-[#141A1F]/90 p-0.5 backdrop-blur-xs">
                {(
                  [
                    ['dsm_mesh', 'DSM Mesh', Mountain],
                    ['point_cloud', 'Point Cloud', Sparkles],
                    ['dod_surface', 'DoD Beda Tinggi', Layers],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setRenderMode(id);
                      if (id === 'dod_surface') setColorRamp('dod');
                    }}
                    className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      renderMode === id
                        ? 'bg-[#293640] text-[#E9EDF0]'
                        : 'text-[#8D9BA6] hover:text-[#E9EDF0]'
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                    {label}
                  </button>
                ))}
              </div>

              {/* Color Ramp Selector */}
              {renderMode !== 'dod_surface' && (
                <div className="flex items-center rounded border border-[#2E3942] bg-[#141A1F]/90 p-0.5 backdrop-blur-xs">
                  {(
                    [
                      ['ortho', 'Ortho'],
                      ['hypsometric', 'Elevasi'],
                      ['dod', 'Cut/Fill'],
                      ['slope', 'Slope°'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setColorRamp(id)}
                      className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                        colorRamp === id
                          ? 'bg-[#293640] text-[#F0B43C]'
                          : 'text-[#8D9BA6] hover:text-[#E9EDF0]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {/* Layer Overlays */}
              <div className="flex items-center gap-1 rounded border border-[#2E3942] bg-[#141A1F]/90 px-1.5 py-0.5 backdrop-blur-xs">
                <button
                  type="button"
                  onClick={() => setShowContours((v) => !v)}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    showContours ? 'bg-[#293640] text-[#E9EDF0]' : 'text-[#8D9BA6] hover:text-[#E9EDF0]'
                  }`}
                >
                  Kontur
                </button>
                <button
                  type="button"
                  onClick={() => setShowReferenceSurface((v) => !v)}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    showReferenceSurface
                      ? 'bg-[#243B55] text-[#8CC2FF]'
                      : 'text-[#8D9BA6] hover:text-[#E9EDF0]'
                  }`}
                  title="Tampilkan bidang datum/permukaan awal 3D"
                >
                  {mode === 'stockpile' ? 'Base TIN' : 'Surface T0'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowUavPlan((v) => !v)}
                  className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    showUavPlan
                      ? 'bg-[#243B55] text-[#8CC2FF]'
                      : 'text-[#8D9BA6] hover:text-[#E9EDF0]'
                  }`}
                >
                  <Plane className="h-3 w-3" />
                  UAV &amp; GCP
                </button>
                {renderMode !== 'point_cloud' && (
                  <button
                    type="button"
                    onClick={() => setShowWireframe((v) => !v)}
                    className={`rounded px-1.5 py-1 text-[11px] transition-colors ${
                      showWireframe
                        ? 'bg-[#293640] text-[#E9EDF0]'
                        : 'text-[#8D9BA6] hover:text-[#E9EDF0]'
                    }`}
                    title="Tampilkan mesh wireframe"
                  >
                    <Grid3X3 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Floating Top-Right Camera & Vertical Exaggeration Controls */}
            <div className="pointer-events-auto absolute top-3 right-3 hidden flex-col items-end gap-2 sm:flex">
              <div className="flex items-center gap-1 rounded border border-[#2E3942] bg-[#141A1F]/90 p-0.5 backdrop-blur-xs">
                {(
                  [
                    ['iso', 'Iso'],
                    ['top', 'Plan'],
                    ['low', 'Bench'],
                  ] as const
                ).map(([preset, label]) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setCameraSignal((s) => ({ preset, seq: s.seq + 1 }))}
                    className="rounded px-2 py-1 text-[11px] text-[#96A3AE] hover:bg-[#25313A] hover:text-[#E9EDF0]"
                  >
                    {label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setCameraSignal((s) => ({ preset: 'reset', seq: s.seq + 1 }))}
                  className="rounded p-1 text-[#96A3AE] hover:bg-[#25313A] hover:text-[#E9EDF0]"
                  title="Reset kamera"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              </div>

              <div className="flex items-center gap-2 rounded border border-[#2E3942] bg-[#141A1F]/90 px-2.5 py-1.5 text-[11px] backdrop-blur-xs">
                <span className="text-[#8D9BA6]">Skala Z</span>
                <input
                  type="range"
                  min={1}
                  max={2.4}
                  step={0.05}
                  value={zExaggeration}
                  onChange={(e) => setZExaggeration(Number(e.target.value))}
                  className="survey-slider w-16"
                />
                <span className="w-8 text-right font-mono tabular-nums text-[#E9EDF0]">
                  {zExaggeration.toFixed(1)}×
                </span>
              </div>

              {renderMode === 'point_cloud' && (
                <div className="flex items-center gap-2 rounded border border-[#2E3942] bg-[#141A1F]/90 px-2.5 py-1.5 text-[11px] backdrop-blur-xs">
                  <span className="text-[#8D9BA6]">Titik</span>
                  <input
                    type="range"
                    min={0.8}
                    max={3.2}
                    step={0.1}
                    value={pointSize}
                    onChange={(e) => setPointSize(Number(e.target.value))}
                    className="survey-slider w-16"
                  />
                  <span className="w-8 text-right font-mono tabular-nums text-[#E9EDF0]">
                    {pointSize.toFixed(1)}
                  </span>
                </div>
              )}
            </div>

            {/* Bottom-Left Live Cursor UTM Telemetry HUD */}
            <div className="pointer-events-none absolute bottom-3 left-3 flex flex-col gap-1.5">
              <div className="rounded border border-[#2E3942] bg-[#12171B]/90 px-3 py-1.5 font-mono text-[11px] tabular-nums backdrop-blur-xs">
                {cursorReadout ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span className="text-[#96A3AE]">
                      E <span className="text-[#E9EDF0]">{cursorReadout.easting.toFixed(1)}</span>
                    </span>
                    <span className="text-[#96A3AE]">
                      N <span className="text-[#E9EDF0]">{cursorReadout.northing.toFixed(1)}</span>
                    </span>
                    <span className="text-[#96A3AE]">
                      Z <span className="text-[#E9EDF0]">{cursorReadout.zAfter.toFixed(2)} m</span>
                    </span>
                    <span
                      className={
                        cursorReadout.deltaZ < -lodThresholdM
                          ? 'text-[#E05A47]'
                          : cursorReadout.deltaZ > lodThresholdM
                            ? 'text-[#2EA89C]'
                            : 'text-[#96A3AE]'
                      }
                    >
                      ΔZ {cursorReadout.deltaZ >= 0 ? '+' : ''}
                      {cursorReadout.deltaZ.toFixed(2)} m
                    </span>
                    <span className="text-[#D9A036]">Slope {cursorReadout.slopeDeg.toFixed(1)}°</span>
                  </div>
                ) : (
                  <span className="text-[#8D9BA6]">
                    Arahkan kursor ke model 3D untuk inspeksi koordinat UTM, elevasi &amp; ΔZ · Drag untuk orbit
                  </span>
                )}
              </div>
            </div>

            {/* Bottom-Right Cartographic Colorbar Legend */}
            <div className="pointer-events-none absolute right-3 bottom-3 hidden rounded border border-[#2E3942] bg-[#12171B]/90 px-2.5 py-2 text-[10px] backdrop-blur-xs sm:block">
              {effectiveLegendRamp === 'dod' && (
                <div className="space-y-1">
                  <div className="flex justify-between gap-4 text-[#96A3AE]">
                    <span>Cut (−{maxAbsDelta.toFixed(1)}m)</span>
                    <span>LoD ±{lodThresholdM.toFixed(2)}m</span>
                    <span>Fill (+{maxAbsDelta.toFixed(1)}m)</span>
                  </div>
                  <div
                    className="h-2 w-48 rounded-xs"
                    style={{
                      background:
                        'linear-gradient(90deg, #9E1C24 0%, #E05A47 28%, #525C66 47%, #525C66 53%, #2EA89C 72%, #127378 100%)',
                    }}
                  />
                </div>
              )}
              {effectiveLegendRamp === 'hypsometric' && (
                <div className="space-y-1">
                  <div className="flex justify-between gap-4 font-mono text-[#96A3AE]">
                    <span>{afterEpoch.dem.minZ.toFixed(1)} m ASL</span>
                    <span>Elevasi DSM</span>
                    <span>{afterEpoch.dem.maxZ.toFixed(1)} m</span>
                  </div>
                  <div
                    className="h-2 w-48 rounded-xs"
                    style={{
                      background:
                        'linear-gradient(90deg, #24476B 0%, #367073 22%, #5C8A5C 44%, #B0A15C 66%, #C27545 84%, #E3D9C7 100%)',
                    }}
                  />
                </div>
              )}
              {effectiveLegendRamp === 'slope' && (
                <div className="space-y-1">
                  <div className="flex justify-between gap-4 font-mono text-[#96A3AE]">
                    <span>0° Datar</span>
                    <span>Kemiringan Lereng</span>
                    <span>60°+ Highwall</span>
                  </div>
                  <div
                    className="h-2 w-48 rounded-xs"
                    style={{
                      background:
                        'linear-gradient(90deg, #295957 0%, #4D8F6B 25%, #D9AB3D 55%, #DB6138 80%, #AD242E 100%)',
                    }}
                  />
                </div>
              )}
              {effectiveLegendRamp === 'ortho' && (
                <div className="flex items-center gap-3 text-[#96A3AE]">
                  <span className="flex items-center gap-1">
                    <span className="h-2 w-2 rounded-xs bg-[#A3734A]" /> OB / Bench
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="h-2 w-2 rounded-xs bg-[#292B30] border border-[#4D565E]" /> Coal
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="h-2 w-2 rounded-xs bg-[#8F8778]" /> Haul Road
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="h-2 w-2 rounded-xs bg-[#3D5738]" /> Topsoil
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Bottom Collapsible Cross-Section Profile Drawer */}
          <section className="shrink-0 border-t border-[#2E3942] bg-[#161C21]">
            <button
              type="button"
              onClick={() => setProfileOpen((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-2 text-left text-xs font-medium text-[#CBD4DC] hover:bg-[#1C242B]"
            >
              <span className="flex items-center gap-2">
                <Eye className="h-3.5 w-3.5 text-[#38E2D1]" />
                Profil Penampang Melintang (Cross-Section A–B)
                <span className="font-mono text-[11px] text-[#8D9BA6]">
                  · {crossSection.totalLengthM.toFixed(1)} m
                </span>
              </span>
              {profileOpen ? (
                <ChevronDown className="h-4 w-4 text-[#8D9BA6]" />
              ) : (
                <ChevronUp className="h-4 w-4 text-[#8D9BA6]" />
              )}
            </button>

            {profileOpen && (
              <div className="border-t border-[#232D35] px-4 pt-2.5 pb-3">
                <CrossSectionChart
                  mode={mode}
                  profile={crossSection}
                  beforeLabel={
                    mode === 'open_pit'
                      ? `Baseline (${beforeEpoch.shortLabel})`
                      : `Base Surface (${BASE_METHOD_LABELS[baseMethod].label})`
                  }
                  afterLabel={`DSM Aktif (${afterEpoch.shortLabel})`}
                />
              </div>
            )}
          </section>
        </main>

        {/* Right Survey Analysis & Controls Inspector */}
        <aside className="w-full shrink-0 overflow-y-auto border-t border-[#2E3942] bg-[#181E23] lg:w-[390px] lg:border-t-0 lg:border-l">
          <div className="divide-y divide-[#27313A]">
            {/* Section 1: Survey Epoch / ROI / Base Plane Setup */}
            <div className="space-y-3 p-4">
              {mode === 'open_pit' ? (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[#E9EDF0]">
                    Perbandingan Epoch Survei Drone
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1 text-[11px] text-[#8D9BA6]">
                      <span>Permukaan Awal (Before)</span>
                      <select
                        value={beforeEpochIdx}
                        onChange={(e) => {
                          const next = Number(e.target.value);
                          setBeforeEpochIdx(next);
                          if (next >= afterEpochIdx) {
                            setAfterEpochIdx(Math.min(activeDataset.epochs.length - 1, next + 1));
                          }
                        }}
                        className="w-full rounded border border-[#2E3942] bg-[#12171B] px-2 py-1.5 font-mono text-xs text-[#E9EDF0] focus:border-[#D9A036] focus:outline-none"
                      >
                        {activeDataset.epochs.slice(0, -1).map((ep, idx) => (
                          <option key={ep.id} value={idx}>
                            {ep.shortLabel}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1 text-[11px] text-[#8D9BA6]">
                      <span>Permukaan Baru (After)</span>
                      <select
                        value={afterEpochIdx}
                        onChange={(e) => {
                          const next = Number(e.target.value);
                          setAfterEpochIdx(next);
                          if (next <= beforeEpochIdx) {
                            setBeforeEpochIdx(Math.max(0, next - 1));
                          }
                        }}
                        className="w-full rounded border border-[#2E3942] bg-[#12171B] px-2 py-1.5 font-mono text-xs text-[#E9EDF0] focus:border-[#D9A036] focus:outline-none"
                      >
                        {activeDataset.epochs.map((ep, idx) => (
                          <option key={ep.id} value={idx} disabled={idx === 0}>
                            {ep.shortLabel}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[#E9EDF0]">
                    Metode Bidang Dasar (Base Surface)
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(Object.keys(BASE_METHOD_LABELS) as BasePlaneMethod[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setBaseMethod(m)}
                        className={`rounded border px-2 py-1.5 text-left text-[11px] font-medium transition-colors ${
                          baseMethod === m
                            ? 'border-[#4A8FE7] bg-[#1E3147] text-[#E9EDF0]'
                            : 'border-[#2E3942] bg-[#13181C] text-[#96A3AE] hover:border-[#41505C] hover:text-[#E9EDF0]'
                        }`}
                      >
                        {BASE_METHOD_LABELS[m].label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] leading-snug text-[#8D9BA6]">
                    {BASE_METHOD_LABELS[baseMethod].hint}
                  </p>
                </div>
              )}

              {/* ROI Preset Selector */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-[#CBD4DC]">Area Hitung (ROI Poligon)</span>
                  <span className="font-mono text-[#8D9BA6]">
                    {fmtInt(volumeResult.planAreaM2)} m² (
                    {(volumeResult.planAreaM2 / 10000).toFixed(2)} ha)
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {activeDataset.rois.map((roi) => {
                    const isActive = !customPolygon && selectedRoiId === roi.id;
                    return (
                      <button
                        key={roi.id}
                        type="button"
                        onClick={() => handleSelectPresetRoi(roi.id)}
                        className={`rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          isActive
                            ? 'border-[#D9A036] bg-[#D9A036]/18 text-[#F8DF9D]'
                            : 'border-[#2E3942] bg-[#13181C] text-[#96A3AE] hover:text-[#E9EDF0]'
                        }`}
                      >
                        {roi.shortName}
                      </button>
                    );
                  })}
                  {customPolygon && (
                    <span className="rounded border border-[#F0B43C] bg-[#D9A036]/20 px-2.5 py-1 text-[11px] font-medium text-[#F8DF9D]">
                      Poligon Kustom ({customPolygon.length} pts)
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Section 2: Volumetric KPI Summary */}
            <div className="space-y-3 p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#E9EDF0]">
                  Ringkasan Volume (TIN Prism)
                </span>
                <span className="font-mono text-[10px] text-[#8D9BA6]">
                  RMSE ±{(Math.hypot(beforeEpoch.rmseZ, afterEpoch.rmseZ) * 100).toFixed(1)} cm
                </span>
              </div>

              {mode === 'open_pit' ? (
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded border border-[#E05A47]/35 bg-[#E05A47]/10 p-2.5">
                    <div className="text-[11px] text-[#E5978B]">Volume Galian (Cut)</div>
                    <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#E9EDF0]">
                      {fmtInt(volumeResult.cutVolumeM3)}{' '}
                      <span className="text-xs font-normal text-[#E5978B]">m³</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-[#C68D84]">
                      Maks −{fmtDec(volumeResult.maxCutDepthM, 1)} m · {fmtInt(volumeResult.cutAreaM2)} m²
                    </div>
                  </div>

                  <div className="rounded border border-[#2EA89C]/35 bg-[#2EA89C]/10 p-2.5">
                    <div className="text-[11px] text-[#7BD4CA]">Volume Timbunan (Fill)</div>
                    <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#E9EDF0]">
                      {fmtInt(volumeResult.fillVolumeM3)}{' '}
                      <span className="text-xs font-normal text-[#7BD4CA]">m³</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-[#7EB7B0]">
                      Maks +{fmtDec(volumeResult.maxFillHeightM, 1)} m · {fmtInt(volumeResult.fillAreaM2)} m²
                    </div>
                  </div>

                  <div className="rounded border border-[#2E3942] bg-[#13181C] p-2.5">
                    <div className="text-[11px] text-[#8D9BA6]">Selisih Bersih (Net)</div>
                    <div
                      className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                        volumeResult.netVolumeM3 < 0 ? 'text-[#E05A47]' : 'text-[#2EA89C]'
                      }`}
                    >
                      {volumeResult.netVolumeM3 >= 0 ? '+' : ''}
                      {fmtInt(volumeResult.netVolumeM3)} m³
                    </div>
                  </div>

                  <div className="rounded border border-[#2E3942] bg-[#13181C] p-2.5">
                    <div className="text-[11px] text-[#8D9BA6]">Ketidakpastian (1σ)</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#D9A036]">
                      ±{fmtInt(volumeResult.uncertaintyRandomM3)} m³
                    </div>
                    <div className="font-mono text-[10px] text-[#7E8C98]">
                      Bias maks ±{fmtInt(volumeResult.uncertaintySystematicM3)} m³
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded border border-[#2EA89C]/40 bg-[#2EA89C]/12 p-2.5">
                    <div className="text-[11px] text-[#7BD4CA]">Volume Stockpile (LCM)</div>
                    <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#E9EDF0]">
                      {fmtInt(volumeResult.fillVolumeM3)}{' '}
                      <span className="text-xs font-normal text-[#7BD4CA]">m³</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-[#7EB7B0]">
                      Tinggi maks {fmtDec(volumeResult.maxFillHeightM, 1)} m
                    </div>
                  </div>

                  <div className="rounded border border-[#D9A036]/35 bg-[#D9A036]/10 p-2.5">
                    <div className="text-[11px] text-[#F1CD7B]">Estimasi Tonase</div>
                    <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#E9EDF0]">
                      {fmtInt(engineeringMetrics.tonnage)}{' '}
                      <span className="text-xs font-normal text-[#F1CD7B]">ton</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-[#C8AE74]">
                      ρ {effectiveDensity.toFixed(2)} t/m³
                    </div>
                  </div>

                  <div className="rounded border border-[#2E3942] bg-[#13181C] p-2.5">
                    <div className="text-[11px] text-[#8D9BA6]">Kemiringan Dasar</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#8CC2FF]">
                      {volumeResult.basePlaneSummary
                        ? `${volumeResult.basePlaneSummary.slopeDeg.toFixed(2)}°`
                        : '0.00°'}
                    </div>
                    <div className="font-mono text-[10px] text-[#7E8C98]">
                      Toe {volumeResult.basePlaneSummary?.minToeZ.toFixed(1)}–
                      {volumeResult.basePlaneSummary?.maxToeZ.toFixed(1)} m
                    </div>
                  </div>

                  <div className="rounded border border-[#2E3942] bg-[#13181C] p-2.5">
                    <div className="text-[11px] text-[#8D9BA6]">Ketidakpastian (1σ)</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#D9A036]">
                      ±{fmtInt(volumeResult.uncertaintyRandomM3)} m³
                    </div>
                    <div className="font-mono text-[10px] text-[#7E8C98]">
                      Bias maks ±{fmtInt(volumeResult.uncertaintySystematicM3)} m³
                    </div>
                  </div>
                </div>
              )}

              {/* LoD Threshold Control */}
              <div className="rounded border border-[#263038] bg-[#13181C] px-3 py-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#CBD4DC]">Filter Noise LoD (|Δz| threshold)</span>
                  <span className="font-mono tabular-nums text-[#F0B43C]">
                    ±{lodThresholdM.toFixed(2)} m
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.5}
                  step={0.01}
                  value={lodThresholdM}
                  onChange={(e) => setLodThresholdM(Number(e.target.value))}
                  className="survey-slider mt-1.5 w-full"
                />
                <div className="mt-1 flex justify-between font-mono text-[10px] text-[#7B8A96]">
                  <span>0.00m (Raw)</span>
                  <span>
                    Sel aktif: {fmtInt(volumeResult.cellsAboveLod)} /{' '}
                    {fmtInt(volumeResult.cellsEvaluated)}
                  </span>
                  <span>0.50m</span>
                </div>
              </div>
            </div>

            {/* Section 3: Cross-Method Verification Table */}
            <div className="space-y-2.5 p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#E9EDF0]">
                  Verifikasi Silang Metode Numerik
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                    volumeResult.methodDiscrepancyPct < 2.0
                      ? 'bg-[#2EA89C]/15 text-[#7BD4CA]'
                      : 'bg-[#D9A036]/15 text-[#F0B43C]'
                  }`}
                >
                  Δ {volumeResult.methodDiscrepancyPct.toFixed(2)}%
                </span>
              </div>

              <div className="overflow-hidden rounded border border-[#27313A] bg-[#13181C]">
                <table className="w-full text-left font-mono text-[11px] tabular-nums">
                  <thead className="border-b border-[#27313A] bg-[#1A2127] text-[10px] text-[#8D9BA6]">
                    <tr>
                      <th className="px-2.5 py-1.5 font-sans font-medium">Metode Integrasi</th>
                      <th className="px-2 py-1.5 text-right">Cut (m³)</th>
                      <th className="px-2.5 py-1.5 text-right">Fill (m³)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#202930] text-[#CBD4DC]">
                    <tr className="bg-[#1C252C]/50">
                      <td className="px-2.5 py-1.5 font-sans font-medium text-[#E9EDF0]">
                        TIN Prism (Utama)
                      </td>
                      <td className="px-2 py-1.5 text-right text-[#E5978B]">
                        {fmtInt(volumeResult.tinCutM3)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right text-[#7BD4CA]">
                        {fmtInt(volumeResult.tinFillM3)}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-2.5 py-1.5 font-sans text-[#96A3AE]">Grid DoD Cell</td>
                      <td className="px-2 py-1.5 text-right">{fmtInt(volumeResult.gridCutM3)}</td>
                      <td className="px-2.5 py-1.5 text-right">{fmtInt(volumeResult.gridFillM3)}</td>
                    </tr>
                    <tr>
                      <td className="px-2.5 py-1.5 font-sans text-[#96A3AE]">Simpson 2D (Net)</td>
                      <td colSpan={2} className="px-2.5 py-1.5 text-right text-[#CBD4DC]">
                        {volumeResult.simpsonNetM3 >= 0 ? '+' : ''}
                        {fmtInt(volumeResult.simpsonNetM3)} m³
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Base Surface Sensitivity Comparison in Stockpile Mode */}
              {stockpileBaseComparison && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] font-medium text-[#96A3AE]">
                    Sensitivitas Pemilihan Bidang Dasar (Pad Miring)
                  </div>
                  <div className="space-y-1">
                    {stockpileBaseComparison.map((row) => {
                      const tinVol = Math.max(1, stockpileBaseComparison[0].volumeM3);
                      const biasPct = ((row.volumeM3 - tinVol) / tinVol) * 100;
                      const isCurrent = row.method === baseMethod;
                      return (
                        <button
                          key={row.method}
                          type="button"
                          onClick={() => setBaseMethod(row.method)}
                          className={`flex w-full items-center justify-between rounded border px-2.5 py-1 text-[11px] transition-colors ${
                            isCurrent
                              ? 'border-[#4A8FE7]/60 bg-[#1B2B3D] text-[#E9EDF0]'
                              : 'border-transparent bg-[#13181C] text-[#96A3AE] hover:border-[#2E3942]'
                          }`}
                        >
                          <span>{BASE_METHOD_LABELS[row.method].label}</span>
                          <span className="font-mono tabular-nums">
                            {fmtInt(row.volumeM3)} m³{' '}
                            <span
                              className={
                                Math.abs(biasPct) > 5 ? 'text-[#E05A47]' : 'text-[#7BD4CA]'
                              }
                            >
                              ({biasPct >= 0 ? '+' : ''}
                              {biasPct.toFixed(1)}%)
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Section 4: Mining Material & Haulage Conversion */}
            <div className="space-y-2.5 p-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#E9EDF0]">
                <Truck className="h-3.5 w-3.5 text-[#D9A036]" />
                Konversi Material, Tonase &amp; Armada Angkut
              </div>

              <select
                value={commodityId}
                onChange={(e) => {
                  setCommodityId(e.target.value);
                  setCustomDensity(null);
                  setCustomSwell(null);
                }}
                className="w-full rounded border border-[#2E3942] bg-[#12171B] px-2.5 py-1.5 text-xs text-[#E9EDF0] focus:border-[#D9A036] focus:outline-none"
              >
                {COMMODITY_PRESETS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <label className="space-y-1 text-[#8D9BA6]">
                  <span>{mode === 'stockpile' ? 'Bulk Density (t/LCM)' : 'In-Situ SG (t/BCM)'}</span>
                  <input
                    type="number"
                    min={0.5}
                    max={4.5}
                    step={0.05}
                    value={effectiveDensity}
                    onChange={(e) => setCustomDensity(Math.max(0.5, Number(e.target.value) || 1))}
                    className="w-full rounded border border-[#2E3942] bg-[#12171B] px-2 py-1 font-mono text-xs text-[#E9EDF0] focus:border-[#D9A036] focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-[#8D9BA6]">
                  <span>Swell Factor (LCM/BCM)</span>
                  <input
                    type="number"
                    min={1.0}
                    max={2.0}
                    step={0.02}
                    value={effectiveSwell}
                    onChange={(e) => setCustomSwell(Math.max(1.0, Number(e.target.value) || 1.25))}
                    className="w-full rounded border border-[#2E3942] bg-[#12171B] px-2 py-1 font-mono text-xs text-[#E9EDF0] focus:border-[#D9A036] focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-3 gap-1.5 rounded border border-[#263038] bg-[#13181C] p-2.5 font-mono text-[11px] tabular-nums">
                <div>
                  <div className="font-sans text-[10px] text-[#8D9BA6]">Volume BCM</div>
                  <div className="font-semibold text-[#E9EDF0]">{fmtInt(engineeringMetrics.bcm)}</div>
                </div>
                <div>
                  <div className="font-sans text-[10px] text-[#8D9BA6]">Volume LCM</div>
                  <div className="font-semibold text-[#7BD4CA]">{fmtInt(engineeringMetrics.lcm)}</div>
                </div>
                <div>
                  <div className="font-sans text-[10px] text-[#8D9BA6]">Tonase (t)</div>
                  <div className="font-semibold text-[#F0B43C]">
                    {fmtInt(engineeringMetrics.tonnage)}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between rounded bg-[#1D252C] px-2.5 py-1.5 text-[11px]">
                <span className="text-[#96A3AE]">Estimasi Ritase ({activeCommodity.truckName})</span>
                <span className="font-mono font-semibold tabular-nums text-[#E9EDF0]">
                  {fmtInt(engineeringMetrics.trips)} ritase
                </span>
              </div>
            </div>

            {/* Section 5: Interactive 2D Planimetric Map */}
            <div className="space-y-2.5 p-4">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-[#E9EDF0]">
                  <MapIcon className="h-3.5 w-3.5 text-[#38E2D1]" />
                  Peta Planimetri 2D (Orthophoto / DoD)
                </span>
                <span className="font-mono text-[10px] text-[#8D9BA6]">
                  {afterEpoch.dem.width.toFixed(0)} × {afterEpoch.dem.height.toFixed(0)} m
                </span>
              </div>

              <PlanimetricMap
                mode={mode}
                dem={afterEpoch.dem}
                slopeGrid={slopeGrid}
                volumeResult={volumeResult}
                colorRamp={effectiveLegendRamp}
                lodThresholdM={lodThresholdM}
                roiPolygon={activeRoiPolygon}
                transect={transect}
                gcps={activeDataset.gcps}
                isCustomRoi={customPolygon !== null}
                onTransectChange={setTransect}
                onCustomPolygonComplete={(poly) => setCustomPolygon(poly)}
                onResetCustomRoi={() => setCustomPolygon(null)}
              />
            </div>
          </div>
        </aside>
      </div>

      <MethodologyModal
        open={methodologyOpen}
        onClose={() => setMethodologyOpen(false)}
        crs={activeDataset.crs}
      />
    </div>
  );
}

export default App;
