import { useState } from 'react';
import type { CrossSectionResult, SurveyMode } from '../geospatial/types';

interface CrossSectionChartProps {
  mode: SurveyMode;
  profile: CrossSectionResult;
  beforeLabel: string;
  afterLabel: string;
}

export function CrossSectionChart({
  mode,
  profile,
  beforeLabel,
  afterLabel,
}: CrossSectionChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const { samples, totalLengthM } = profile;

  if (samples.length < 2) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-[#96A3AE]">
        Seret garis pada peta planimetri 2D untuk menampilkan penampang elevasi.
      </div>
    );
  }

  // SVG logical coordinate system
  const svgW = 860;
  const svgH = 152;
  const padL = 50;
  const padR = 16;
  const padT = 14;
  const padB = 24;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const s of samples) {
    if (s.zBefore < minZ) minZ = s.zBefore;
    if (s.zAfter < minZ) minZ = s.zAfter;
    if (s.zBefore > maxZ) maxZ = s.zBefore;
    if (s.zAfter > maxZ) maxZ = s.zAfter;
  }
  const spanZ = Math.max(4, maxZ - minZ);
  const yMin = minZ - spanZ * 0.1;
  const yMax = maxZ + spanZ * 0.1;

  const toX = (dist: number) => padL + (dist / Math.max(1e-3, totalLengthM)) * plotW;
  const toY = (z: number) => padT + (1 - (z - yMin) / (yMax - yMin)) * plotH;

  const beforePath = samples
    .map((s, i) => `${i === 0 ? 'M' : 'L'}${toX(s.distanceM).toFixed(1)},${toY(s.zBefore).toFixed(1)}`)
    .join(' ');
  const afterPath = samples
    .map((s, i) => `${i === 0 ? 'M' : 'L'}${toX(s.distanceM).toFixed(1)},${toY(s.zAfter).toFixed(1)}`)
    .join(' ');

  // Build separate shaded polygons for Cut (after < before) and Fill (after > before)
  const cutPolys: string[] = [];
  const fillPolys: string[] = [];

  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const x0 = toX(a.distanceM);
    const x1 = toX(b.distanceM);
    const d0 = a.deltaZ;
    const d1 = b.deltaZ;

    if (d0 >= 0 && d1 >= 0) {
      fillPolys.push(
        `${x0.toFixed(1)},${toY(a.zBefore).toFixed(1)} ${x1.toFixed(1)},${toY(b.zBefore).toFixed(1)} ${x1.toFixed(1)},${toY(b.zAfter).toFixed(1)} ${x0.toFixed(1)},${toY(a.zAfter).toFixed(1)}`,
      );
    } else if (d0 <= 0 && d1 <= 0) {
      cutPolys.push(
        `${x0.toFixed(1)},${toY(a.zBefore).toFixed(1)} ${x1.toFixed(1)},${toY(b.zBefore).toFixed(1)} ${x1.toFixed(1)},${toY(b.zAfter).toFixed(1)} ${x0.toFixed(1)},${toY(a.zAfter).toFixed(1)}`,
      );
    }
  }

  const yTicks = 4;
  const xTicks = 5;
  const activeSample = hoverIdx !== null ? samples[hoverIdx] : null;

  const handleMouseMove = (ev: React.MouseEvent<SVGSVGElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const relX = ((ev.clientX - rect.left) / rect.width) * svgW;
    const norm = Math.max(0, Math.min(1, (relX - padL) / plotW));
    setHoverIdx(Math.round(norm * (samples.length - 1)));
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-4">
          <span className="flex items-center gap-1.5 text-[#96A3AE]">
            <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-[#4A8FE7]" />
            {beforeLabel}
          </span>
          <span className="flex items-center gap-1.5 text-[#E9EDF0]">
            <span className="inline-block h-0.5 w-4 bg-[#E9EDF0]" />
            {afterLabel}
          </span>
          {mode === 'open_pit' && (
            <span className="flex items-center gap-1 text-[#E05A47]">
              <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#E05A47]/45 border border-[#E05A47]" />
              Cut ({profile.cutAreaM2.toFixed(1)} m²)
            </span>
          )}
          <span className="flex items-center gap-1 text-[#2EA89C]">
            <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#2EA89C]/45 border border-[#2EA89C]" />
            {mode === 'stockpile' ? 'Profil Stockpile' : 'Fill'} ({profile.fillAreaM2.toFixed(1)} m²)
          </span>
        </div>

        <div className="flex items-center gap-3 font-mono tabular-nums text-[#B4C0CA]">
          <span>Panjang: {totalLengthM.toFixed(1)} m</span>
          <span>Slope Maks: {profile.maxSlopeDeg.toFixed(1)}°</span>
          {activeSample && (
            <span className="rounded bg-[#212930] px-2 py-0.5 text-[#F0B43C]">
              STA {activeSample.distanceM.toFixed(1)}m · Z₁ {activeSample.zBefore.toFixed(2)}m · Z₂{' '}
              {activeSample.zAfter.toFixed(2)}m · ΔZ{' '}
              {activeSample.deltaZ >= 0 ? '+' : ''}
              {activeSample.deltaZ.toFixed(2)}m
            </span>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        className="h-36 w-full select-none rounded border border-[#253039] bg-[#12171B]"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        {/* Horizontal elevation gridlines */}
        {Array.from({ length: yTicks + 1 }).map((_, idx) => {
          const zVal = yMin + ((yMax - yMin) * idx) / yTicks;
          const y = toY(zVal);
          return (
            <g key={`y-${idx}`}>
              <line
                x1={padL}
                y1={y}
                x2={svgW - padR}
                y2={y}
                stroke="#222C34"
                strokeWidth={1}
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                fill="#7D8C98"
                fontSize={9.5}
                fontFamily="IBM Plex Mono, monospace"
              >
                {zVal.toFixed(1)}m
              </text>
            </g>
          );
        })}

        {/* Vertical chainage gridlines */}
        {Array.from({ length: xTicks + 1 }).map((_, idx) => {
          const dVal = (totalLengthM * idx) / xTicks;
          const x = toX(dVal);
          return (
            <g key={`x-${idx}`}>
              <line
                x1={x}
                y1={padT}
                x2={x}
                y2={svgH - padB}
                stroke="#1E272E"
                strokeWidth={1}
              />
              <text
                x={x}
                y={svgH - 7}
                textAnchor="middle"
                fill="#7D8C98"
                fontSize={9.5}
                fontFamily="IBM Plex Mono, monospace"
              >
                {idx === 0 ? 'A (0m)' : idx === xTicks ? `B (${dVal.toFixed(0)}m)` : `${dVal.toFixed(0)}m`}
              </text>
            </g>
          );
        })}

        {/* Shaded Cut & Fill Polygons */}
        {cutPolys.map((pts, i) => (
          <polygon key={`c-${i}`} points={pts} fill="rgba(224, 90, 71, 0.34)" />
        ))}
        {fillPolys.map((pts, i) => (
          <polygon key={`f-${i}`} points={pts} fill="rgba(46, 168, 156, 0.34)" />
        ))}

        {/* Reference / Baseline surface */}
        <path
          d={beforePath}
          fill="none"
          stroke="#4A8FE7"
          strokeWidth={1.75}
          strokeDasharray="5 3"
        />

        {/* Active DSM surface */}
        <path d={afterPath} fill="none" stroke="#E9EDF0" strokeWidth={2} />

        {/* Interactive Hover Crosshair */}
        {activeSample && (
          <g>
            <line
              x1={toX(activeSample.distanceM)}
              y1={padT}
              x2={toX(activeSample.distanceM)}
              y2={svgH - padB}
              stroke="#F0B43C"
              strokeWidth={1}
              strokeDasharray="3 2"
            />
            <circle
              cx={toX(activeSample.distanceM)}
              cy={toY(activeSample.zBefore)}
              r={3.5}
              fill="#4A8FE7"
              stroke="#121619"
              strokeWidth={1.2}
            />
            <circle
              cx={toX(activeSample.distanceM)}
              cy={toY(activeSample.zAfter)}
              r={4}
              fill="#F0B43C"
              stroke="#121619"
              strokeWidth={1.2}
            />
          </g>
        )}
      </svg>
    </div>
  );
}
