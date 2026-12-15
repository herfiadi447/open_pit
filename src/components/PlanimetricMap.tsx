import { useEffect, useRef, useState } from 'react';
import { Pencil, RotateCcw, Scissors, Check } from 'lucide-react';
import { evaluateTerrainColor } from '../geospatial/colorRamps';
import type {
  ColorRamp,
  DEMGrid,
  GCPMarker,
  Point2D,
  SurveyMode,
  VolumeResult,
} from '../geospatial/types';

type MapTool = 'transect' | 'polygon';

interface PlanimetricMapProps {
  mode: SurveyMode;
  dem: DEMGrid;
  slopeGrid: Float32Array;
  volumeResult: VolumeResult;
  colorRamp: ColorRamp;
  lodThresholdM: number;
  roiPolygon: Point2D[] | null;
  transect: [Point2D, Point2D];
  gcps: GCPMarker[];
  isCustomRoi: boolean;
  onTransectChange: (t: [Point2D, Point2D]) => void;
  onCustomPolygonComplete: (poly: Point2D[]) => void;
  onResetCustomRoi: () => void;
}

export function PlanimetricMap({
  mode,
  dem,
  slopeGrid,
  volumeResult,
  colorRamp,
  lodThresholdM,
  roiPolygon,
  transect,
  gcps,
  isCustomRoi,
  onTransectChange,
  onCustomPolygonComplete,
  onResetCustomRoi,
}: PlanimetricMapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bitmapRef = useRef<HTMLCanvasElement | null>(null);
  const [tool, setTool] = useState<MapTool>('transect');
  const [draftPoly, setDraftPoly] = useState<Point2D[]>([]);
  const [dragStart, setDragStart] = useState<Point2D | null>(null);
  const [hoverPt, setHoverPt] = useState<Point2D | null>(null);

  // Clear unfinished draft polygon if survey mode changes
  useEffect(() => {
    setDraftPoly([]);
    setDragStart(null);
  }, [mode]);

  // 1. Render DEM raster heatmap onto an offscreen canvas whenever raster/ramp changes
  useEffect(() => {
    const { cols, rows } = dem;
    const offscreen = document.createElement('canvas');
    offscreen.width = cols;
    offscreen.height = rows;
    const ctx = offscreen.getContext('2d');
    if (!ctx) return;

    const img = ctx.createImageData(cols, rows);
    const maxAbsDelta = Math.max(1.5, volumeResult.maxCutDepthM, volumeResult.maxFillHeightM);
    const dimOutside = Boolean(roiPolygon && roiPolygon.length >= 3 && mode === 'stockpile');

    for (let r = 0; r < rows; r++) {
      // North-up: row = rows - 1 is top pixel (yCanvas = 0)
      const canvasRow = rows - 1 - r;
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const rgb = evaluateTerrainColor({
          ramp: colorRamp,
          dem,
          index: idx,
          slopeDeg: slopeGrid[idx],
          deltaZ: volumeResult.deltaGrid[idx],
          maxAbsDelta,
          lodThresholdM,
          insideRoi: volumeResult.roiMask[idx] === 1,
          dimOutsideRoi: dimOutside,
        });

        // Subtle north-west hillshade modulation on 2D raster
        const cL = Math.max(0, c - 1);
        const rU = Math.min(rows - 1, r + 1);
        const dz = (dem.z[r * cols + c] - dem.z[r * cols + cL]) * 0.5 +
          (dem.z[r * cols + c] - dem.z[rU * cols + c]) * 0.5;
        const shade = Math.max(0.74, Math.min(1.18, 1 + dz * 0.08));

        const p = (canvasRow * cols + c) * 4;
        img.data[p] = Math.min(255, Math.round(rgb[0] * 255 * shade));
        img.data[p + 1] = Math.min(255, Math.round(rgb[1] * 255 * shade));
        img.data[p + 2] = Math.min(255, Math.round(rgb[2] * 255 * shade));
        img.data[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    bitmapRef.current = offscreen;
  }, [dem, slopeGrid, volumeResult, colorRamp, lodThresholdM, roiPolygon, mode]);

  // 2. Composite bitmap + vector overlays (ROI, draft polygon, transect, GCPs, scale bar)
  useEffect(() => {
    const canvas = canvasRef.current;
    const bmp = bitmapRef.current;
    if (!canvas || !bmp) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bmp, 0, 0, W, H);

    const toPx = (pt: Point2D): [number, number] => [
      (pt.x / dem.width) * W,
      (1 - pt.y / dem.height) * H,
    ];

    // Subtle UTM reference grid
    ctx.strokeStyle = 'rgba(233, 237, 240, 0.12)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const gx = (W * i) / 4;
      const gy = (H * i) / 4;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, H);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(W, gy);
      ctx.stroke();
    }

    // Active ROI polygon
    if (roiPolygon && roiPolygon.length >= 3) {
      ctx.beginPath();
      roiPolygon.forEach((p, i) => {
        const [px, py] = toPx(p);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(217, 160, 54, 0.08)';
      ctx.fill();
      ctx.strokeStyle = '#F0B43C';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Draft polygon being digitized
    if (tool === 'polygon' && draftPoly.length > 0) {
      ctx.beginPath();
      draftPoly.forEach((p, i) => {
        const [px, py] = toPx(p);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if (hoverPt) {
        const [hx, hy] = toPx(hoverPt);
        ctx.lineTo(hx, hy);
      }
      ctx.strokeStyle = '#FDE047';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const p of draftPoly) {
        const [px, py] = toPx(p);
        ctx.fillStyle = '#FDE047';
        ctx.beginPath();
        ctx.arc(px, py, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // GCP triangles
    for (const g of gcps) {
      const [gx, gy] = toPx(g);
      ctx.fillStyle = '#E05A47';
      ctx.strokeStyle = '#121619';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(gx, gy - 4.5);
      ctx.lineTo(gx + 4, gy + 3.5);
      ctx.lineTo(gx - 4, gy + 3.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Cross-section line A -> B
    const [ax, ay] = toPx(transect[0]);
    const [bx, by] = toPx(transect[1]);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.strokeStyle = '#121619';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = '#38E2D1';
    ctx.lineWidth = 2;
    ctx.stroke();

    const drawEndpoint = (x: number, y: number, label: string, color: string) => {
      ctx.fillStyle = color;
      ctx.strokeStyle = '#121619';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#121619';
      ctx.font = 'bold 9px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x, y + 0.5);
    };
    drawEndpoint(ax, ay, 'A', '#38E2D1');
    drawEndpoint(bx, by, 'B', '#FF6B57');

    // North Arrow (top-right)
    ctx.fillStyle = 'rgba(18, 22, 25, 0.78)';
    ctx.fillRect(W - 30, 8, 22, 26);
    ctx.fillStyle = '#D9A036';
    ctx.font = 'bold 10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('N', W - 19, 18);
    ctx.beginPath();
    ctx.moveTo(W - 19, 22);
    ctx.lineTo(W - 15, 30);
    ctx.lineTo(W - 23, 30);
    ctx.closePath();
    ctx.fill();

    // Scale Bar (bottom-left)
    const barMeters = 50;
    const barPx = (barMeters / dem.width) * W;
    ctx.fillStyle = 'rgba(18, 22, 25, 0.78)';
    ctx.fillRect(8, H - 24, barPx + 14, 17);
    ctx.fillStyle = '#E9EDF0';
    ctx.fillRect(14, H - 12, barPx, 2.5);
    ctx.font = '500 9px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`${barMeters} m`, 14, H - 15);
  }, [dem, slopeGrid, volumeResult, colorRamp, lodThresholdM, roiPolygon, transect, gcps, tool, draftPoly, hoverPt]);

  const eventToWorld = (ev: React.MouseEvent<HTMLCanvasElement>): Point2D => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    return {
      x: u * dem.width,
      y: (1 - v) * dem.height,
    };
  };

  const handleMouseDown = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = eventToWorld(ev);
    if (tool === 'transect') {
      setDragStart(pt);
    } else {
      setDraftPoly((prev) => [...prev, pt]);
    }
  };

  const handleMouseMove = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = eventToWorld(ev);
    setHoverPt(pt);
    if (tool === 'transect' && dragStart) {
      if (Math.hypot(pt.x - dragStart.x, pt.y - dragStart.y) > 4) {
        onTransectChange([dragStart, pt]);
      }
    }
  };

  const handleMouseUp = () => {
    setDragStart(null);
  };

  const handleFinishPolygon = () => {
    if (draftPoly.length >= 3) {
      onCustomPolygonComplete(draftPoly);
      setDraftPoly([]);
      setTool('transect');
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 rounded bg-[#14191D] p-0.5 border border-[#2E3942]">
          <button
            type="button"
            onClick={() => {
              setTool('transect');
              setDraftPoly([]);
            }}
            className={`flex items-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              tool === 'transect'
                ? 'bg-[#25313A] text-[#38E2D1]'
                : 'text-[#96A3AE] hover:text-[#E9EDF0]'
            }`}
          >
            <Scissors className="h-3 w-3" />
            Potong A–B
          </button>
          <button
            type="button"
            onClick={() => setTool('polygon')}
            className={`flex items-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              tool === 'polygon'
                ? 'bg-[#25313A] text-[#F0B43C]'
                : 'text-[#96A3AE] hover:text-[#E9EDF0]'
            }`}
          >
            <Pencil className="h-3 w-3" />
            Poligon ROI
          </button>
        </div>

        <div className="flex items-center gap-1">
          {tool === 'polygon' && draftPoly.length >= 3 && (
            <button
              type="button"
              onClick={handleFinishPolygon}
              className="flex items-center gap-1 rounded bg-[#D9A036] px-2 py-1 text-[11px] font-semibold text-[#121619] hover:bg-[#E7B54D]"
            >
              <Check className="h-3 w-3" />
              Hitung ({draftPoly.length})
            </button>
          )}
          {(isCustomRoi || draftPoly.length > 0) && (
            <button
              type="button"
              onClick={() => {
                setDraftPoly([]);
                onResetCustomRoi();
              }}
              className="flex items-center gap-1 rounded border border-[#2E3942] bg-[#1D242B] px-2 py-1 text-[11px] text-[#96A3AE] hover:text-[#E9EDF0]"
              title="Kembalikan poligon preset"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          )}
        </div>
      </div>

      <div className="relative overflow-hidden rounded border border-[#2E3942] bg-[#101519]">
        <canvas
          ref={canvasRef}
          width={320}
          height={320}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={() => {
            setDragStart(null);
            setHoverPt(null);
          }}
          onDoubleClick={handleFinishPolygon}
          className="block aspect-square w-full cursor-crosshair select-none"
        />
      </div>

      <p className="text-[11px] leading-snug text-[#8D9BA6]">
        {tool === 'transect'
          ? 'Klik & seret di peta 2D untuk menggeser garis penampang melintang A–B secara langsung.'
          : 'Klik minimal 3 titik batas toe-line / ROI, lalu klik ganda atau tekan tombol Hitung.'}
      </p>
    </div>
  );
}
