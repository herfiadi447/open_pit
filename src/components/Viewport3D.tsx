import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { evaluateTerrainColor } from '../geospatial/colorRamps';
import {
  densifyPolygon,
  generateContours,
  pointInPolygon,
  sampleBilinear,
} from '../geospatial/geometry';
import type {
  ColorRamp,
  CRSInfo,
  CursorReadout,
  DEMGrid,
  GCPMarker,
  Point2D,
  Point3D,
  RenderMode,
  SurveyMode,
  VolumeResult,
} from '../geospatial/types';

export type CameraPreset = 'iso' | 'top' | 'low' | 'reset';

interface Viewport3DProps {
  mode: SurveyMode;
  crs: CRSInfo;
  afterDem: DEMGrid;
  slopeGrid: Float32Array;
  volumeResult: VolumeResult;
  roiPolygon: Point2D[] | null;
  transect: [Point2D, Point2D];
  gcps: GCPMarker[];
  flightLines: Point3D[][];
  renderMode: RenderMode;
  colorRamp: ColorRamp;
  zExaggeration: number;
  lodThresholdM: number;
  pointSize: number;
  showContours: boolean;
  showWireframe: boolean;
  showReferenceSurface: boolean;
  showUavPlan: boolean;
  cameraPresetSignal: { preset: CameraPreset; seq: number };
  onCursorMove: (readout: CursorReadout | null) => void;
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const meshLike = obj as THREE.Mesh | THREE.Line | THREE.Points;
    if (meshLike.geometry) {
      meshLike.geometry.dispose();
    }
    if (meshLike.material) {
      const mats = Array.isArray(meshLike.material) ? meshLike.material : [meshLike.material];
      for (const m of mats) m.dispose();
    }
  });
}

/** Deterministic sub-cell jitter for realistic dense SfM/MVS point cloud scatter. */
function hashJitter(i: number, salt: number): number {
  let h = (i * 374761393 + salt * 668265263) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return (((h ^ (h >> 16)) >>> 0) / 4294967295) - 0.5;
}

export function Viewport3D({
  mode,
  crs,
  afterDem,
  slopeGrid,
  volumeResult,
  roiPolygon,
  transect,
  gcps,
  flightLines,
  renderMode,
  colorRamp,
  zExaggeration,
  lodThresholdM,
  pointSize,
  showContours,
  showWireframe,
  showReferenceSurface,
  showUavPlan,
  cameraPresetSignal,
  onCursorMove,
}: Viewport3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const terrainGroupRef = useRef<THREE.Group | null>(null);
  const overlayGroupRef = useRef<THREE.Group | null>(null);
  const pickTargetRef = useRef<THREE.Mesh | null>(null);
  const reticleRef = useRef<THREE.Mesh | null>(null);
  const latestDataRef = useRef({
    afterDem,
    slopeGrid,
    volumeResult,
    roiPolygon,
    crs,
    zExaggeration,
    onCursorMove,
  });

  latestDataRef.current = {
    afterDem,
    slopeGrid,
    volumeResult,
    roiPolygon,
    crs,
    zExaggeration,
    onCursorMove,
  };

  // Initialize WebGLRenderer, scene, lighting, controls, and raycasting once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x101519);
    scene.fog = new THREE.Fog(0x101519, 360, 820);
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      44,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.5,
      1500,
    );
    camera.position.set(175, 145, 195);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.minDistance = 28;
    controls.maxDistance = 540;
    controls.zoomToCursor = true;
    controls.target.set(0, 6, 0);
    controlsRef.current = controls;

    // Cartographic three-point lighting (NW directional sun for natural relief hillshade)
    const hemiLight = new THREE.HemisphereLight(0xd9e8f6, 0x3a3228, 0.8);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff3de, 2.25);
    sunLight.position.set(-140, 220, -120);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(2048, 2048);
    sunLight.shadow.camera.left = -180;
    sunLight.shadow.camera.right = 180;
    sunLight.shadow.camera.top = 180;
    sunLight.shadow.camera.bottom = -180;
    sunLight.shadow.camera.near = 30;
    sunLight.shadow.camera.far = 520;
    sunLight.shadow.bias = -0.0004;
    sunLight.shadow.normalBias = 0.04;
    scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0x7ca7d9, 0.55);
    rimLight.position.set(150, 90, 140);
    scene.add(rimLight);

    // Subtle ground datum grid below the geological block model
    const baseGridHelper = new THREE.GridHelper(340, 34, 0x2a353e, 0x1c2329);
    baseGridHelper.position.y = -12;
    scene.add(baseGridHelper);

    // Subtle North compass arrow on the grid floor (-Z = North)
    const northArrowGeo = new THREE.ConeGeometry(4, 11, 4);
    northArrowGeo.rotateX(-Math.PI / 2);
    const northArrowMat = new THREE.MeshBasicMaterial({ color: 0xd9a036 });
    const northArrow = new THREE.Mesh(northArrowGeo, northArrowMat);
    northArrow.position.set(0, -11.5, -148);
    scene.add(northArrow);

    const terrainGroup = new THREE.Group();
    const overlayGroup = new THREE.Group();
    scene.add(terrainGroup, overlayGroup);
    terrainGroupRef.current = terrainGroup;
    overlayGroupRef.current = overlayGroup;

    // Hover surface reticle ring
    const reticleGeo = new THREE.RingGeometry(1.1, 1.8, 24);
    reticleGeo.rotateX(-Math.PI / 2);
    const reticleMat = new THREE.MeshBasicMaterial({
      color: 0xf4c762,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    const reticle = new THREE.Mesh(reticleGeo, reticleMat);
    reticle.visible = false;
    reticle.renderOrder = 20;
    scene.add(reticle);
    reticleRef.current = reticle;

    // Raycasting pointer inspection
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let lastPickMs = 0;

    const handlePointerMove = (ev: PointerEvent) => {
      if (ev.buttons !== 0) return; // skip while orbiting/panning
      const now = performance.now();
      if (now - lastPickMs < 24) return;
      lastPickMs = now;

      const target = pickTargetRef.current;
      if (!target) return;

      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((ev.clientX - rect.left) / rect.width) * 2 - 1,
        -((ev.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObject(target, false);

      const state = latestDataRef.current;
      if (hits.length === 0) {
        reticle.visible = false;
        state.onCursorMove(null);
        return;
      }

      const pt = hits[0].point;
      reticle.position.set(pt.x, pt.y + 0.35, pt.z);
      reticle.visible = true;

      const { afterDem: dem, slopeGrid: slopes, volumeResult: vol, roiPolygon: poly, crs: c } = state;
      const localX = pt.x + dem.width * 0.5;
      const localY = -pt.z + dem.height * 0.5;
      if (localX < 0 || localX > dem.width || localY < 0 || localY > dem.height) {
        state.onCursorMove(null);
        return;
      }

      const zAfter = sampleBilinear(dem.z, dem.cols, dem.rows, dem.cellSize, localX, localY);
      const zBefore = sampleBilinear(
        vol.baseSurfaceGrid,
        dem.cols,
        dem.rows,
        dem.cellSize,
        localX,
        localY,
      );
      const slopeDeg = sampleBilinear(slopes, dem.cols, dem.rows, dem.cellSize, localX, localY);
      const insideRoi = !poly || poly.length < 3 || pointInPolygon(localX, localY, poly);

      state.onCursorMove({
        x: localX,
        y: localY,
        easting: c.originEasting + localX,
        northing: c.originNorthing + localY,
        zBefore,
        zAfter,
        deltaZ: zAfter - zBefore,
        slopeDeg,
        insideRoi,
      });
    };

    const handlePointerLeave = () => {
      reticle.visible = false;
      latestDataRef.current.onCursorMove(null);
    };

    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('pointerleave', handlePointerLeave);

    // ResizeObserver keeps viewport crisp when bottom cross-section drawer opens/closes
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(1, Math.floor(entry.contentRect.width));
        const h = Math.max(1, Math.floor(entry.contentRect.height));
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);

    let lastFrameMs = performance.now();
    renderer.setAnimationLoop(() => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - lastFrameMs) / 1000);
      lastFrameMs = now;
      controls.update(dt);
      renderer.render(scene, camera);
    });

    return () => {
      renderer.setAnimationLoop(null);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('pointerleave', handlePointerLeave);
      controls.dispose();
      disposeObject3D(scene);
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      sceneRef.current = null;
      cameraRef.current = null;
      controlsRef.current = null;
      terrainGroupRef.current = null;
      overlayGroupRef.current = null;
      pickTargetRef.current = null;
      reticleRef.current = null;
    };
  }, []);

  // Respond to camera preset actions & mode switches
  useEffect(() => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;

    const span = Math.max(afterDem.width, afterDem.height);
    const { preset } = cameraPresetSignal;

    if (preset === 'top') {
      camera.position.set(0, span * 1.18, 12);
      controls.target.set(0, 4, 0);
    } else if (preset === 'low') {
      camera.position.set(span * 0.62, span * 0.24, span * 0.64);
      controls.target.set(mode === 'open_pit' ? -12 : 0, 2, mode === 'open_pit' ? 8 : 0);
    } else {
      // 'iso' or 'reset'
      camera.position.set(span * 0.72, span * 0.58, span * 0.8);
      controls.target.set(0, 5, 0);
    }
    controls.update();
  }, [cameraPresetSignal, mode, afterDem.width, afterDem.height]);

  // Build / rebuild 3D Terrain DSM Mesh, Skirt, Point Cloud & Reference Base Surface
  useEffect(() => {
    const group = terrainGroupRef.current;
    if (!group) return;

    disposeObject3D(group);
    group.clear();
    pickTargetRef.current = null;

    const { cols, rows, cellSize, width, height, z, minZ } = afterDem;
    const count = cols * rows;
    const halfW = width * 0.5;
    const halfH = height * 0.5;
    const zDatum = minZ;
    const skirtBottomY = -10.5;

    const effectiveRamp: ColorRamp = renderMode === 'dod_surface' ? 'dod' : colorRamp;
    const maxAbsDelta = Math.max(
      1.5,
      volumeResult.maxCutDepthM,
      volumeResult.maxFillHeightM,
    );
    const dimOutsideRoi = Boolean(roiPolygon && roiPolygon.length >= 3 && mode === 'stockpile');

    // Compute positions & linear-space vertex colors once for mesh/point cloud reuse
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const tmpColor = new THREE.Color();

    for (let r = 0; r < rows; r++) {
      const worldZ = -(r * cellSize - halfH);
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const worldX = c * cellSize - halfW;
        const worldY = (z[idx] - zDatum) * zExaggeration;

        positions[idx * 3] = worldX;
        positions[idx * 3 + 1] = worldY;
        positions[idx * 3 + 2] = worldZ;

        const rgb = evaluateTerrainColor({
          ramp: effectiveRamp,
          dem: afterDem,
          index: idx,
          slopeDeg: slopeGrid[idx],
          deltaZ: volumeResult.deltaGrid[idx],
          maxAbsDelta,
          lodThresholdM,
          insideRoi: volumeResult.roiMask[idx] === 1,
          dimOutsideRoi,
        });
        tmpColor.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);
        colors[idx * 3] = tmpColor.r;
        colors[idx * 3 + 1] = tmpColor.g;
        colors[idx * 3 + 2] = tmpColor.b;
      }
    }

    // Shared indexed triangle grid
    const quadCount = (cols - 1) * (rows - 1);
    const indices = new Uint32Array(quadCount * 6);
    let ptr = 0;
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = r * cols + c;
        const b = a + 1;
        const d = a + cols;
        const e = d + 1;
        indices[ptr++] = a;
        indices[ptr++] = b;
        indices[ptr++] = e;
        indices[ptr++] = a;
        indices[ptr++] = e;
        indices[ptr++] = d;
      }
    }

    const meshGeo = new THREE.BufferGeometry();
    meshGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    meshGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    meshGeo.setIndex(new THREE.BufferAttribute(indices, 1));
    meshGeo.computeVertexNormals();
    meshGeo.computeBoundingSphere();

    if (renderMode === 'point_cloud') {
      // Invisible proxy mesh for accurate raycasting cursor elevation readouts
      const proxyMat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
      const proxyMesh = new THREE.Mesh(meshGeo, proxyMat);
      group.add(proxyMesh);
      pickTargetRef.current = proxyMesh;

      // Dense photogrammetric point cloud with slight realistic SfM sub-cell scatter
      const pcPositions = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        pcPositions[i * 3] = positions[i * 3] + hashJitter(i, 13) * cellSize * 0.55;
        pcPositions[i * 3 + 1] = positions[i * 3 + 1] + hashJitter(i, 29) * 0.08;
        pcPositions[i * 3 + 2] = positions[i * 3 + 2] + hashJitter(i, 47) * cellSize * 0.55;
      }

      const pcGeo = new THREE.BufferGeometry();
      pcGeo.setAttribute('position', new THREE.BufferAttribute(pcPositions, 3));
      pcGeo.setAttribute('color', new THREE.BufferAttribute(colors.slice(), 3));
      pcGeo.computeBoundingSphere();

      const pcMat = new THREE.PointsMaterial({
        size: pointSize,
        vertexColors: true,
        sizeAttenuation: true,
      });
      const cloud = new THREE.Points(pcGeo, pcMat);
      group.add(cloud);
    } else {
      // Solid PBR terrain DSM surface
      const meshMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.87,
        metalness: 0.04,
        side: THREE.DoubleSide,
      });
      const terrainMesh = new THREE.Mesh(meshGeo, meshMat);
      terrainMesh.receiveShadow = true;
      terrainMesh.castShadow = true;
      group.add(terrainMesh);
      pickTargetRef.current = terrainMesh;

      // Optional wireframe overlay
      if (showWireframe) {
        const wireMat = new THREE.MeshBasicMaterial({
          color: 0xd9e4ec,
          wireframe: true,
          transparent: true,
          opacity: 0.16,
          depthWrite: false,
        });
        const wireMesh = new THREE.Mesh(meshGeo.clone(), wireMat);
        wireMesh.position.y = 0.08;
        group.add(wireMesh);
      }

      // Geological cutaway block skirt along all 4 boundaries
      const skirtVerts: number[] = [];
      const addSkirtStrip = (ringIndices: number[]) => {
        for (let i = 0; i < ringIndices.length - 1; i++) {
          const i0 = ringIndices[i];
          const i1 = ringIndices[i + 1];
          const x0 = positions[i0 * 3];
          const y0 = positions[i0 * 3 + 1];
          const z0 = positions[i0 * 3 + 2];
          const x1 = positions[i1 * 3];
          const y1 = positions[i1 * 3 + 1];
          const z1 = positions[i1 * 3 + 2];

          skirtVerts.push(
            x0, y0, z0,
            x1, y1, z1,
            x1, skirtBottomY, z1,
            x0, y0, z0,
            x1, skirtBottomY, z1,
            x0, skirtBottomY, z0,
          );
        }
      };

      const southEdge: number[] = [];
      const northEdge: number[] = [];
      const westEdge: number[] = [];
      const eastEdge: number[] = [];
      for (let c = 0; c < cols; c++) {
        southEdge.push(c);
        northEdge.push((rows - 1) * cols + (cols - 1 - c));
      }
      for (let r = 0; r < rows; r++) {
        eastEdge.push(r * cols + (cols - 1));
        westEdge.push((rows - 1 - r) * cols);
      }
      addSkirtStrip(southEdge);
      addSkirtStrip(eastEdge);
      addSkirtStrip(northEdge);
      addSkirtStrip(westEdge);

      const skirtGeo = new THREE.BufferGeometry();
      skirtGeo.setAttribute('position', new THREE.Float32BufferAttribute(skirtVerts, 3));
      skirtGeo.computeVertexNormals();
      const skirtMat = new THREE.MeshStandardMaterial({
        color: 0x1c232a,
        roughness: 0.94,
        metalness: 0.05,
        side: THREE.DoubleSide,
      });
      group.add(new THREE.Mesh(skirtGeo, skirtMat));
    }

    // Translucent Reference / Base Surface (Before Epoch in Open-Pit, or TIN/Best-Fit Plane in Stockpile)
    if (showReferenceSurface) {
      const refZ = volumeResult.baseSurfaceGrid;
      const mask = volumeResult.roiMask;
      const refVerts: number[] = [];

      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          const i00 = r * cols + c;
          const i10 = i00 + 1;
          const i01 = i00 + cols;
          const i11 = i01 + 1;

          if (mask[i00] + mask[i10] + mask[i01] + mask[i11] < 3) continue;

          // Only draw reference triangles where surfaces differ noticeably or in stockpile mode
          if (mode === 'open_pit') {
            const maxDiff = Math.max(
              Math.abs(volumeResult.deltaGrid[i00]),
              Math.abs(volumeResult.deltaGrid[i10]),
              Math.abs(volumeResult.deltaGrid[i01]),
              Math.abs(volumeResult.deltaGrid[i11]),
            );
            if (maxDiff < Math.max(0.25, lodThresholdM)) continue;
          }

          const pushV = (idx: number) => {
            const rr = Math.floor(idx / cols);
            const cc = idx % cols;
            refVerts.push(
              cc * cellSize - halfW,
              (refZ[idx] - zDatum) * zExaggeration + 0.04,
              -(rr * cellSize - halfH),
            );
          };

          pushV(i00);
          pushV(i10);
          pushV(i11);
          pushV(i00);
          pushV(i11);
          pushV(i01);
        }
      }

      if (refVerts.length > 0) {
        const refGeo = new THREE.BufferGeometry();
        refGeo.setAttribute('position', new THREE.Float32BufferAttribute(refVerts, 3));
        refGeo.computeVertexNormals();

        const refFillMat = new THREE.MeshBasicMaterial({
          color: 0x4a8fe7,
          transparent: true,
          opacity: mode === 'stockpile' ? 0.34 : 0.24,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const refMesh = new THREE.Mesh(refGeo, refFillMat);
        refMesh.renderOrder = 4;
        group.add(refMesh);

        const refWireMat = new THREE.MeshBasicMaterial({
          color: 0x7cb8ff,
          wireframe: true,
          transparent: true,
          opacity: 0.3,
          depthWrite: false,
        });
        const refWire = new THREE.Mesh(refGeo.clone(), refWireMat);
        refWire.renderOrder = 5;
        group.add(refWire);
      }
    }
  }, [
    afterDem,
    slopeGrid,
    volumeResult,
    roiPolygon,
    mode,
    renderMode,
    colorRamp,
    zExaggeration,
    lodThresholdM,
    pointSize,
    showWireframe,
    showReferenceSurface,
  ]);

  // Build / rebuild 3D Overlays: Contours, ROI Boundary, Cross-Section Curtain, UAV Flight Plan & GCPs
  useEffect(() => {
    const overlay = overlayGroupRef.current;
    if (!overlay) return;

    disposeObject3D(overlay);
    overlay.clear();

    const { cols, rows, cellSize, width, height, z, minZ } = afterDem;
    const halfW = width * 0.5;
    const halfH = height * 0.5;
    const zDatum = minZ;

    const toWorld = (x: number, y: number, elev: number, lift = 0): THREE.Vector3 =>
      new THREE.Vector3(x - halfW, (elev - zDatum) * zExaggeration + lift, -(y - halfH));

    // 1. Topographic Contours (Marching Squares)
    if (showContours) {
      const interval = mode === 'open_pit' ? 3.0 : 1.5;
      const segs = generateContours(afterDem, interval, 4);
      const minorPos: number[] = [];
      const majorPos: number[] = [];

      for (const s of segs) {
        const yWorld = (s.elevation - zDatum) * zExaggeration + 0.14;
        const targetArr = s.isMajor ? majorPos : minorPos;
        targetArr.push(
          s.x1 - halfW,
          yWorld,
          -(s.y1 - halfH),
          s.x2 - halfW,
          yWorld,
          -(s.y2 - halfH),
        );
      }

      if (minorPos.length > 0) {
        const minorGeo = new THREE.BufferGeometry();
        minorGeo.setAttribute('position', new THREE.Float32BufferAttribute(minorPos, 3));
        const minorMat = new THREE.LineBasicMaterial({
          color: 0xd0dce5,
          transparent: true,
          opacity: 0.24,
        });
        overlay.add(new THREE.LineSegments(minorGeo, minorMat));
      }

      if (majorPos.length > 0) {
        const majorGeo = new THREE.BufferGeometry();
        majorGeo.setAttribute('position', new THREE.Float32BufferAttribute(majorPos, 3));
        const majorMat = new THREE.LineBasicMaterial({
          color: 0xf2ece1,
          transparent: true,
          opacity: 0.55,
        });
        overlay.add(new THREE.LineSegments(majorGeo, majorMat));
      }
    }

    // 2. Active ROI Polygon draped onto terrain surface + corner survey pins
    if (roiPolygon && roiPolygon.length >= 3) {
      const dense = densifyPolygon(roiPolygon, 2.0);
      const pts: THREE.Vector3[] = dense.map((p) => {
        const elev = sampleBilinear(z, cols, rows, cellSize, p.x, p.y);
        return toWorld(p.x, p.y, elev, 0.45);
      });
      pts.push(pts[0].clone()); // close loop safely without LineLoop

      const roiGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const roiMat = new THREE.LineBasicMaterial({ color: 0xf0b43c });
      overlay.add(new THREE.Line(roiGeo, roiMat));

      // Corner survey stakes (InstancedMesh for 1 draw call)
      const pinGeo = new THREE.CylinderGeometry(0.45, 0.45, 2.4, 8);
      const pinMat = new THREE.MeshStandardMaterial({
        color: 0xf0b43c,
        emissive: 0x5c3e08,
        roughness: 0.4,
      });
      const pins = new THREE.InstancedMesh(pinGeo, pinMat, roiPolygon.length);
      const dummy = new THREE.Object3D();
      roiPolygon.forEach((p, idx) => {
        const elev = sampleBilinear(z, cols, rows, cellSize, p.x, p.y);
        const w = toWorld(p.x, p.y, elev, 1.2);
        dummy.position.copy(w);
        dummy.updateMatrix();
        pins.setMatrixAt(idx, dummy.matrix);
      });
      pins.instanceMatrix.needsUpdate = true;
      overlay.add(pins);
    }

    // 3. Interactive Cross-Section Transect (A -> B) draped on terrain + vertical curtain
    const [tStart, tEnd] = transect;
    const tSteps = 80;
    const topLinePts: THREE.Vector3[] = [];
    const curtainVerts: number[] = [];

    for (let i = 0; i <= tSteps; i++) {
      const t = i / tSteps;
      const px = tStart.x + (tEnd.x - tStart.x) * t;
      const py = tStart.y + (tEnd.y - tStart.y) * t;
      const zAft = sampleBilinear(z, cols, rows, cellSize, px, py);
      const zBef = sampleBilinear(volumeResult.baseSurfaceGrid, cols, rows, cellSize, px, py);
      const pTop = toWorld(px, py, Math.max(zAft, zBef), 0.55);
      topLinePts.push(pTop);

      if (i > 0) {
        const prevT = (i - 1) / tSteps;
        const prevX = tStart.x + (tEnd.x - tStart.x) * prevT;
        const prevY = tStart.y + (tEnd.y - tStart.y) * prevT;
        const prevZAft = sampleBilinear(z, cols, rows, cellSize, prevX, prevY);
        const prevZBef = sampleBilinear(
          volumeResult.baseSurfaceGrid,
          cols,
          rows,
          cellSize,
          prevX,
          prevY,
        );

        const aTop = toWorld(prevX, prevY, Math.max(prevZAft, prevZBef), 0.55);
        const aBot = toWorld(prevX, prevY, Math.min(prevZAft, prevZBef) - 1.2, 0);
        const bTop = pTop;
        const bBot = toWorld(px, py, Math.min(zAft, zBef) - 1.2, 0);

        curtainVerts.push(
          aTop.x, aTop.y, aTop.z,
          bTop.x, bTop.y, bTop.z,
          bBot.x, bBot.y, bBot.z,
          aTop.x, aTop.y, aTop.z,
          bBot.x, bBot.y, bBot.z,
          aBot.x, aBot.y, aBot.z,
        );
      }
    }

    const transectGeo = new THREE.BufferGeometry().setFromPoints(topLinePts);
    const transectMat = new THREE.LineBasicMaterial({ color: 0x38e2d1 });
    overlay.add(new THREE.Line(transectGeo, transectMat));

    if (curtainVerts.length > 0) {
      const curtainGeo = new THREE.BufferGeometry();
      curtainGeo.setAttribute('position', new THREE.Float32BufferAttribute(curtainVerts, 3));
      const curtainMat = new THREE.MeshBasicMaterial({
        color: 0x38e2d1,
        transparent: true,
        opacity: 0.17,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      overlay.add(new THREE.Mesh(curtainGeo, curtainMat));
    }

    // A and B end-point vertical beacons
    const beaconGeo = new THREE.SphereGeometry(1.6, 14, 10);
    const beaconMatA = new THREE.MeshStandardMaterial({
      color: 0x38e2d1,
      emissive: 0x0f5c54,
      roughness: 0.3,
    });
    const beaconMatB = new THREE.MeshStandardMaterial({
      color: 0xff6b57,
      emissive: 0x611c14,
      roughness: 0.3,
    });
    const beaconA = new THREE.Mesh(beaconGeo, beaconMatA);
    beaconA.position.copy(topLinePts[0]).add(new THREE.Vector3(0, 2.2, 0));
    const beaconB = new THREE.Mesh(beaconGeo, beaconMatB);
    beaconB.position.copy(topLinePts[topLinePts.length - 1]).add(new THREE.Vector3(0, 2.2, 0));
    overlay.add(beaconA, beaconB);

    // 4. Simulated UAV Crosshatch Flight Plan & Survey GCP Targets
    if (showUavPlan) {
      const camStations: THREE.Vector3[] = [];
      for (const strip of flightLines) {
        const linePts = strip.map((p) => toWorld(p.x, p.y, p.z, 0));
        camStations.push(...linePts);
        const flGeo = new THREE.BufferGeometry().setFromPoints(linePts);
        const flMat = new THREE.LineBasicMaterial({
          color: 0x62a8f7,
          transparent: true,
          opacity: 0.55,
        });
        overlay.add(new THREE.Line(flGeo, flMat));
      }

      // Camera exposure markers along flight grid
      const camGeo = new THREE.OctahedronGeometry(1.1, 0);
      const camMat = new THREE.MeshBasicMaterial({ color: 0x9ccbff });
      const camInst = new THREE.InstancedMesh(camGeo, camMat, camStations.length);
      const dummy = new THREE.Object3D();
      camStations.forEach((p, idx) => {
        dummy.position.copy(p);
        dummy.updateMatrix();
        camInst.setMatrixAt(idx, dummy.matrix);
      });
      camInst.instanceMatrix.needsUpdate = true;
      overlay.add(camInst);

      // RTK Ground Control Points (GCP) pyramids on terrain
      const gcpGeo = new THREE.ConeGeometry(1.9, 3.6, 4);
      const gcpMat = new THREE.MeshStandardMaterial({
        color: 0xff5a47,
        emissive: 0x5c1811,
        roughness: 0.35,
      });
      const gcpInst = new THREE.InstancedMesh(gcpGeo, gcpMat, gcps.length);
      gcps.forEach((g, idx) => {
        const elev = sampleBilinear(z, cols, rows, cellSize, g.x, g.y);
        dummy.position.copy(toWorld(g.x, g.y, elev, 1.8));
        dummy.updateMatrix();
        gcpInst.setMatrixAt(idx, dummy.matrix);
      });
      gcpInst.instanceMatrix.needsUpdate = true;
      overlay.add(gcpInst);
    }
  }, [
    afterDem,
    volumeResult,
    roiPolygon,
    transect,
    gcps,
    flightLines,
    mode,
    zExaggeration,
    showContours,
    showUavPlan,
  ]);

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full overflow-hidden bg-[#101519] cursor-grab active:cursor-grabbing"
      aria-label="3D UAV Photogrammetry Terrain Viewport"
    />
  );
}
