# TerraVol — UAV Photogrammetry Mining Volumetric Survey

Interactive web application demonstrating **real-world mining volumetric surveying methods** from UAV/drone photogrammetry DSM outputs in a 3D WebGL workstation.

Because raw proprietary mine survey files are not publicly shareable, **TerraVol** synthesizes deterministic, geologically realistic UAV photogrammetry datasets (WGS 84 / UTM Zone 50S, `EPSG:32750`) and runs **production-grade numerical integration and geospatial algorithms** in real time inside the browser.

## Key Capabilities

- **Dual Mining Survey Modes**
  - **Open-Pit Cut & Fill (Multi-Epoch DoD):** Compares multi-month drone DSM epochs (`T0 Jan`, `T1 Feb`, `T2 Mar`) across a terraced open-pit mine with stepped benches, spiral haul ramp, sump, overburden waste dump, and temporary ROM coal pad.
  - **Stockpile TIN Inventory:** Computes stockpile volumes (`SP-01 Coal Windrow`, `SP-02 Crushed Andesite Cone`, `SP-03 Blended Ore Kidney`) sitting on a realistically graded `1.9%` drainage pad so base-surface methodology differences are visually and numerically verifiable.
- **Interactive 3D Terrain & Point Cloud Viewport (Three.js)**
  - Render modes: **DSM Solid PBR Mesh** (with geological cutaway block skirt), **UAV Dense Point Cloud** (`THREE.Points` with SfM scatter), and **DoD Cut/Fill Surface**.
  - Cartographic color ramps: **Ortho/Geology**, **Hypsometric Elevation**, **Diverging Cut/Fill (ΔZ)**, and **Horn 3×3 Slope Gradient (°)**.
  - Overlays: **Marching Squares Topographic Contours**, translucent **Reference/TIN Base Surface**, **UAV Crosshatch Flight Plan & RTK GCP Markers**, **ROI Polygon Boundary**, and **3D Cross-Section Curtain**.
  - Live **Raycasting Telemetry HUD** reporting UTM Easting, Northing, Elevation, ΔZ, and Slope (°) under the cursor.
- **Interactive 2D Planimetric Map & Cross-Section Profiler**
  - Drag anywhere on the 2D orthographic map to slice a live **Elevation Cross-Section (A–B)** with shaded Cut/Fill areas (m²), chainage, and max slope.
  - Digitize a **Custom ROI Polygon** directly on the 2D map to recalculate volume for any custom area or stockpile toe-line.
- **CSV Volumetric Report Export** & **QA/QC Methodology Reference**

## Real Geospatial & Volumetric Methods Implemented

| Domain | Algorithm | Implementation |
| --- | --- | --- |
| Primary Volume | **Dual-Triangle TIN Prism** with **exact analytical zero-plane splitting** | [`src/geospatial/volumeEngine.ts`](src/geospatial/volumeEngine.ts) |
| QA/QC Cross-Check | **Grid-Cell DEM of Difference (DoD)** & **Composite Simpson's 1/3 2D** | [`src/geospatial/volumeEngine.ts`](src/geospatial/volumeEngine.ts) |
| Stockpile Base Surface | **Constrained Ear-Clipping TIN**, **OLS Best-Fit Plane** ($z = ax+by+c$), **Avg Perimeter**, **Lowest Point** | [`src/geospatial/geometry.ts`](src/geospatial/geometry.ts) |
| Error Analysis | **Level of Detection (LoD)** noise filtering & **Wheaton et al. (2010)** RMSE error propagation | [`src/geospatial/volumeEngine.ts`](src/geospatial/volumeEngine.ts) |
| Terrain Derivatives | **Horn's 3×3 Slope Algorithm** (GDAL/QGIS standard) & **Marching Squares Contours** | [`src/geospatial/geometry.ts`](src/geospatial/geometry.ts) |
| Mining Conversions | **BCM / LCM Swell Factor**, Bulk/In-Situ Density Tonnage, and Haul Truck Fleet Trips | [`src/App.tsx`](src/App.tsx) |

## Verification & Local Development

```bash
# Install dependencies
npm install

# Run analytical geometry & volume unit tests (Vitest)
npm test

# Start local development server
npm run dev

# Build static production bundle (ready for Vercel / Netlify / GitHub Pages)
npm run build
```

Analytical unit tests in `src/geospatial/volumeEngine.test.ts` validate exact zero-plane prism splitting, OLS plane fitting, concave polygon triangulation, and recovery of an analytical circular cone ($V = \frac{1}{3}\pi R^2 H$) on a sloped pad within `< 1.5%` numerical error.
