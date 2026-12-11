"use client";

import { useRef, useMemo, useEffect, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { getImageProps, type StaticImageData } from "next/image";
import { useNearViewport } from "@/app/hooks/useNearViewport";
import { useIsMobile } from "@/app/hooks/useIsMobile";
import { SECTION_GRADIENT_LABEL } from "../background/sceneConfig";
import { TOWER_CAMERA } from "./sceneConfig";
import {
  TOWER_BOUNDS,
  TOWER_DATA,
  LATTICE_NODES,
  TOWER_PARTS,
} from "./towerGeometry";

const AUTO_ROTATION_SPEED = 0.3;
const MAX_FRAME_DELTA = 1 / 30;

// Logos ride just outside the glass wall (radius ~44, GLASS_Y below).
const LOGO_RADIUS = 45.0;
const LOGO_OFFSET = 0.0; // Tiny offset to prevent z-fighting

const MIN_LOGO_DISPLAY_HEIGHT = 12.0; // "Wayy bigger" height
const MAX_LOGO_DISPLAY_WIDTH = 32.0; // "Wayy bigger" width
const SLOT_COUNT = 10; // Number of active logos on the tower at once

// ── Tower geometry ──────────────────────────────────────────
// The real GLB meshes live in ./towerGeometry (generated, quantized): the same
// beveled lattice bars, connectors, drum panels and columns as the old model —
// no .glb download and no loader. The scene is normalized to 420 world units
// tall and centered at y=0, exactly like the old useGLTF pipeline.

const MODEL_HEIGHT = 420;
const NORM_SCALE =
  MODEL_HEIGHT / (TOWER_BOUNDS.max[1] - TOWER_BOUNDS.min[1]);
const CENTER_Y =
  ((TOWER_BOUNDS.min[1] + TOWER_BOUNDS.max[1]) / 2) * NORM_SCALE;

const COLORS = {
  lattice: "#e9e7e2", // Silver-grey ball bars
  latticeEdge: "#3a3f45", // Outlines on the ball
  column: "#cbb189", // Concrete tan shafts
  columnBrace: "#b39d77", // Cross-braces between the columns
  drumTrim: "#c4ae87", // Concrete trim above/below the window band
  base: "#a3967f",
  ink: "#1f2226", // Outlines on the body
};
// Junction dots: warm gold-white like the real tower's LEDs, slight variance.
const NODE_COLORS = ["#fff3d4", "#ffe9ae", "#ffd98a"];
const NODE_COLOR_WEIGHTS = [0.55, 0.3, 0.15];
// Glass wall extent in normalized world y. The drum's straight 20-facet wall
// runs 130–176; the flange below and the ring + roof above stay concrete.
// Faces are sorted by centroid, so these sit just inside the wall's edges.
const GLASS_Y: [number, number] = [131, 175];
// Two panes per drum facet, so every other mullion lands on a facet corner.
const GLASS_PANES = 40;
const SPHERE_OPACITY = 0.9;
const NODE_RADIUS = 0.22; // Raw model units — small white dots at bar junctions
// Every so often a dot facing the camera shines: a soft near-white halo
// blooms over it and fades. A small pool caps how many shine at once.
const TWINKLES_PER_SECOND = 2.5;
const TWINKLE_DURATION = 1.2; // seconds
const SHINE_COLOR = "#fffbe8";
const SHINE_SIZE = 3.2; // Raw model units — halo diameter at full bloom
const SHINE_POOL = 6;

// ── Types ───────────────────────────────────────────────────
interface SponsorPlacement {
  theta: number;
  y: number;
  sponsorIndex: number;
  displayWidth: number; // Actual width of the logo in world units
  displayHeight: number; // Actual height of the logo in world units
  initialSponsorIndex: number;
}

interface SponsorData {
  name: string;
  logo?: StaticImageData;
}

interface TowerSceneProps {
  sponsors: SponsorData[];
}

// ── Seeded PRNG for reproducible layout ─────────────────────
function seededRandom(seed: number) {
  let s = seed;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
}

// ── Hybrid stratified-grid + AABB placement ────────────────
// Step 1: Divide cylinder band into a grid for even spatial coverage
// Step 2: Assign logos to shuffled cells (largest first get priority)
// Step 3: Jitter within cell, AABB-check against all placed logos
// Result: even distribution + zero overlaps + natural randomness

function generateSlots(): SponsorPlacement[] {
  const slots: SponsorPlacement[] = [];
  const rows = 2;
  const cols = SLOT_COUNT / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const initialSponsorIndex = r * cols + c;
      const theta = (c * (Math.PI * 2)) / cols + (r * Math.PI) / cols; // Staggered rows
      const y = r === 0 ? 142 : 160; // Fixed heights in the blue band

      slots.push({
        theta: theta % (Math.PI * 2),
        y,
        sponsorIndex: initialSponsorIndex,
        initialSponsorIndex,
        displayWidth: MAX_LOGO_DISPLAY_WIDTH, // Default, will be adjusted per sponsor
        displayHeight: MIN_LOGO_DISPLAY_HEIGHT,
      });
    }
  }
  return slots;
}

// ── SVG dimension fix ───────────────────────────────────────
// Three.js TextureLoader rasterizes SVGs via <img>. If the SVG has no explicit
// width/height attributes (only viewBox), the browser produces a 0×0 bitmap,
// causing "texSubImage2D: bad image data" / "Texture is immutable" WebGL errors.
// This fetches the raw SVG text, injects concrete pixel dimensions derived from
// the viewBox, and returns an object URL loadCappedTexture can draw from.
const SVG_RASTER_SIZE = 512; // px — enough for crisp logos on the tower

async function patchSvgUrl(url: string): Promise<string> {
  if (!url.toLowerCase().endsWith(".svg")) return url;
  try {
    const res = await fetch(url);
    if (!res.ok) return url;
    const text = await res.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(text, "image/svg+xml");
    const svg = doc.querySelector("svg");
    if (!svg) return url;

    const hasW = svg.hasAttribute("width");
    const hasH = svg.hasAttribute("height");
    if (hasW && hasH) return url; // already fine — keep original URL

    const vb = svg.getAttribute("viewBox");
    if (vb) {
      const parts = vb
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      if (parts.length === 4) {
        const [, , vbW, vbH] = parts;
        const aspect = vbW / vbH;
        const [pw, ph] =
          aspect >= 1
            ? [SVG_RASTER_SIZE, Math.round(SVG_RASTER_SIZE / aspect)]
            : [Math.round(SVG_RASTER_SIZE * aspect), SVG_RASTER_SIZE];
        if (!hasW) svg.setAttribute("width", String(pw));
        if (!hasH) svg.setAttribute("height", String(ph));
      }
    } else {
      // No viewBox either — last resort fallback
      if (!hasW) svg.setAttribute("width", String(SVG_RASTER_SIZE));
      if (!hasH) svg.setAttribute("height", String(SVG_RASTER_SIZE));
    }

    const serialized = new XMLSerializer().serializeToString(doc);
    const blob = new Blob([serialized], { type: "image/svg+xml" });
    return URL.createObjectURL(blob);
  } catch (e) {
    console.warn("[SVG patch] Failed for", url, e);
    return url;
  }
}

// ── Capped logo textures ────────────────────────────────────
// Sponsor logos ship at their source resolution — up to 2000px on the long
// edge — but on the tower each is drawn on an arc roughly 200px wide. Handed
// to the GPU untouched, three.js rounds them up to the next power of two for
// mipmapping, so a 1029x1200 PNG becomes a 2048x2048 texture: ~22MB for a logo
// the size of a postage stamp. Drawing each through a canvas first and capping
// the long edge takes the whole set from ~151MB to ~14MB, with no visible
// difference at the size they are actually rendered.
const MAX_LOGO_TEX = 256;

// Fetch each raster logo through the image optimizer at the capped width
// rather than downloading the full-size source only to shrink it. The src
// getImageProps returns is its 2x candidate, hence half the width. SVGs come
// back untouched (the optimizer skips them), so the SVG patching still applies.
const logoTextureUrl = (logo: StaticImageData) =>
  getImageProps({ src: logo, alt: "", width: MAX_LOGO_TEX / 2 }).props.src;

// Keyed by source URL and never evicted, so each logo is fetched, patched and
// decoded once per page however often the canvas is rebuilt.
const cappedTextureCache = new Map<string, Promise<THREE.Texture>>();

/** A 1x1 transparent texture — alphaTest in the logo material hides it. */
function blankTexture(): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  return new THREE.CanvasTexture(canvas);
}

function loadCappedTexture(url: string): Promise<THREE.Texture> {
  const cached = cappedTextureCache.get(url);
  if (cached) {
    return cached;
  }

  const pending = patchSvgUrl(url).then(
    (src) =>
      new Promise<THREE.Texture>((resolve) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        // The blob holds a patched SVG copy; once decoded it is not needed.
        const release = () => {
          if (src.startsWith("blob:")) URL.revokeObjectURL(src);
        };

        img.onload = () => {
          release();
          const longEdge = Math.max(img.width, img.height);
          if (!longEdge) {
            resolve(blankTexture());
            return;
          }

          const scale = Math.min(1, MAX_LOGO_TEX / longEdge);
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));

          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(blankTexture());
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          const texture = new THREE.CanvasTexture(canvas);
          // colorSpace is deliberately left at the Texture default (NoColorSpace) —
          // the brightness/saturation constants in useWhiteDiscardMaterial are
          // tuned against it.
          texture.anisotropy = 4;
          resolve(texture);
        };

        // A broken logo (say a 404 on a case-sensitive host) becomes a blank
        // texture rather than taking the rest of the set down with it.
        img.onerror = () => {
          release();
          console.warn("[sponsor logo] Failed to load, hiding logo:", url);
          resolve(blankTexture());
        };

        img.src = src;
      }),
  );

  cappedTextureCache.set(url, pending);
  return pending;
}

/**
 * Loads every logo through loadCappedTexture, preserving URL order so slot
 * indices still line up with the sponsor list. Null until the set is complete.
 */
function useCappedTextures(urls: string[]): THREE.Texture[] | null {
  const [textures, setTextures] = useState<THREE.Texture[] | null>(null);
  const urlKey = urls.join("|");

  useEffect(() => {
    let cancelled = false;
    Promise.all(urls.map(loadCappedTexture)).then((loaded) => {
      if (!cancelled) {
        setTextures(loaded);
      }
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlKey]);

  return textures;
}

// ── Near-white discard material ─────────────────────────────
// Discards near-white pixels so logos with white backgrounds render
// transparent — the logo floats on the glass band instead of boxing.
function useWhiteDiscardMaterial(texture: THREE.Texture) {
  return useMemo(() => {
    const mat = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      alphaTest: 0.1,
      side: THREE.DoubleSide,
      depthWrite: false,
      opacity: 1,
    });

    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <map_fragment>",
        `
        #include <map_fragment>

        // Darken and saturate colored logos so they read on the band
        diffuseColor.rgb *= 0.55;
        float luma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
        diffuseColor.rgb = mix(vec3(luma), diffuseColor.rgb, 1.5);
        `,
      );
    };

    return mat;
  }, [texture]);
}

// ── Single sponsor logo ─────────────────────────────────────
function SponsorLogo({
  placement,
  textures,
  groupRotationRef,
  totalSponsors,
}: {
  placement: SponsorPlacement;
  textures: THREE.Texture[];
  groupRotationRef: React.MutableRefObject<number>;
  totalSponsors: number;
}) {
  const [sponsorIdx, setSponsorIdx] = useState(placement.initialSponsorIndex);
  // The slot index is driven by revolution count, which can briefly outrun a
  // shrinking sponsor list; fall back rather than indexing off the end.
  const texture = textures[sponsorIdx] ?? textures[0];

  const arcGeo = useMemo(() => {
    // Canvas-backed now rather than an <img>, so read the size structurally —
    // HTMLCanvasElement carries width/height just as HTMLImageElement does.
    const img = texture.image as { width: number; height: number } | undefined;
    const aspect = img && img.height ? img.width / img.height : 1;

    let h = MIN_LOGO_DISPLAY_HEIGHT;
    let w = h * aspect;
    if (w > MAX_LOGO_DISPLAY_WIDTH) {
      w = MAX_LOGO_DISPLAY_WIDTH;
      h = w / aspect;
    }

    const r = LOGO_RADIUS + LOGO_OFFSET;
    const thetaLen = w / r;
    const thetaStart = -thetaLen / 2;
    const geo = new THREE.CylinderGeometry(
      r,
      r,
      h,
      12,
      1,
      true,
      thetaStart,
      thetaLen,
    );
    const normals = geo.attributes.normal;
    for (let i = 0; i < normals.count; i++) {
      normals.setXYZ(i, -normals.getX(i), -normals.getY(i), -normals.getZ(i));
    }
    return geo;
  }, [texture]);

  useEffect(() => () => arcGeo.dispose(), [arcGeo]);

  // One material per logo shown; the one swapped out is released with it.
  const material = useWhiteDiscardMaterial(texture);
  useEffect(() => () => material.dispose(), [material]);

  useFrame(() => {
    const worldTheta = placement.theta + groupRotationRef.current;
    // Shift trigger phase to 1.4*PI (from 1.0*PI) to swap the logo earlier.
    // This ensures the transition happens shortly after the logo enters the hidden zone.
    const revolution = Math.floor((worldTheta + Math.PI * 1.4) / (Math.PI * 2));
    let nextIdx =
      (placement.initialSponsorIndex + revolution * SLOT_COUNT) % totalSponsors;
    if (nextIdx < 0) nextIdx = (nextIdx + totalSponsors) % totalSponsors;
    if (nextIdx !== sponsorIdx) setSponsorIdx(nextIdx);
  });

  // Local rotation to face outward
  const rotY = placement.theta + Math.PI / 2;

  return (
    <group position={[0, placement.y, 0]} rotation={[0, rotY, 0]}>
      <mesh geometry={arcGeo} material={material} renderOrder={2} />
    </group>
  );
}

// ── Decoded GLB parts ───────────────────────────────────────
// towerGeometry.ts packs every mesh as quantized Int16 positions, Int8
// normals and Uint16 indices behind one base64 blob; decode once into real
// BufferGeometry. World-space coords, pre-normalization (see NORM_SCALE).
function b64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

const QUANT_MAX = 65535;

function decodePositions(
  src: ArrayBuffer,
  byteOffset: number,
  count: number,
): Float32Array {
  const q = new Int16Array(src, byteOffset, count * 3);
  const out = new Float32Array(count * 3);
  const { min, scale } = TOWER_BOUNDS;
  for (let i = 0; i < out.length; i++) {
    out[i] = ((q[i] + 32768) / QUANT_MAX) * scale + min[i % 3];
  }
  return out;
}

interface TowerPart {
  name: string;
  inSphere: boolean;
  geo: THREE.BufferGeometry;
  edges: THREE.EdgesGeometry;
}

// Axis-aligned footprint of a column shaft — used to thread cross-braces
// between the three supports like the real tower's connecting struts.
interface SupportInfo {
  cx: number;
  cz: number;
  yMin: number;
  yMax: number;
  radius: number;
}

// Splits the drum into its straight window wall (glass, with cylindrical UVs
// for the pane maps) and the concrete flange, ring and roof around it.
function splitDrum(
  geo: THREE.BufferGeometry,
): [THREE.BufferGeometry, THREE.BufferGeometry] {
  const flat = geo.toNonIndexed();
  flat.computeBoundingBox();
  const bb = flat.boundingBox!;
  const cx = (bb.min.x + bb.max.x) / 2;
  const cz = (bb.min.z + bb.max.z) / 2;
  const pos = flat.attributes.position;
  const nor = flat.attributes.normal;
  const glass = { p: [] as number[], n: [] as number[], uv: [] as number[] };
  const trim = { p: [] as number[], n: [] as number[] };

  for (let t = 0; t < pos.count; t += 3) {
    const y =
      ((pos.getY(t) + pos.getY(t + 1) + pos.getY(t + 2)) / 3) * NORM_SCALE -
      CENTER_Y;
    const out = y > GLASS_Y[0] && y < GLASS_Y[1] ? glass : trim;
    const us: number[] = [];
    for (let i = t; i < t + 3; i++) {
      out.p.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      out.n.push(nor.getX(i), nor.getY(i), nor.getZ(i));
      us.push(
        (Math.atan2(pos.getZ(i) - cz, pos.getX(i) - cx) + Math.PI) /
          (2 * Math.PI),
      );
    }
    if (out === glass) {
      // A face straddling the atan2 seam would smear every pane across itself.
      const wrap = Math.max(...us) - Math.min(...us) > 0.5;
      us.forEach((u) => glass.uv.push(wrap && u < 0.5 ? u + 1 : u, 0.5));
    }
  }
  flat.dispose();

  const build = (p: number[], n: number[], uv?: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(n, 3));
    if (uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    return g;
  };
  return [build(glass.p, glass.n, glass.uv), build(trim.p, trim.n)];
}

// All meshes, decoded + split into lattice (PlatonicSphere) vs body, with the
// drum further split into glass wall and concrete trim (see splitDrum). The
// sphere is recentred on the Y axis so globeRef spins it instead of orbiting it.
type TowerParts = {
  body: TowerPart[];
  sphere: TowerPart[];
  supports: SupportInfo[];
  sphereCenter: [number, number];
};

function buildTowerParts(): TowerParts {
  const buf = b64ToArrayBuffer(TOWER_DATA);
  const body: TowerPart[] = [];
  const sphere: TowerPart[] = [];
  const supports: SupportInfo[] = [];
  const sphereCenter: [number, number] = [0, 0];

  for (const part of TOWER_PARTS) {
    const geo = new THREE.BufferGeometry();
    const positions = decodePositions(buf, part.posOff, part.vCount);
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    if (part.normOff >= 0) {
      const q = new Int8Array(buf, part.normOff, part.vCount * 3);
      const nor = new Float32Array(part.vCount * 3);
      for (let i = 0; i < nor.length; i++) nor[i] = q[i] / 127;
      geo.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    } else {
      geo.computeVertexNormals();
    }
    geo.setIndex(
      new THREE.BufferAttribute(
        new Uint16Array(buf, part.idxOff, part.iCount),
        1,
      ),
    );

    if (part.inSphere) {
      geo.computeBoundingBox();
      const bb = geo.boundingBox!;
      sphereCenter[0] = (bb.min.x + bb.max.x) / 2;
      sphereCenter[1] = (bb.min.z + bb.max.z) / 2;
      geo.translate(-sphereCenter[0], 0, -sphereCenter[1]);
    }

    if (/mainroom/i.test(part.name)) {
      const [glass, trim] = splitDrum(geo);
      geo.dispose();
      for (const [suffix, g] of [
        ["glass", glass],
        ["trim", trim],
      ] as const) {
        body.push({
          name: `${part.name}_${suffix}`,
          inSphere: false,
          geo: g,
          edges: new THREE.EdgesGeometry(g, 25),
        });
      }
      continue;
    }

    if (/^support/i.test(part.name)) {
      geo.computeBoundingBox();
      const bb = geo.boundingBox!;
      supports.push({
        cx: (bb.min.x + bb.max.x) / 2,
        cz: (bb.min.z + bb.max.z) / 2,
        yMin: bb.min.y,
        yMax: bb.max.y,
        radius: Math.min(
          (bb.max.x - bb.min.x) / 2,
          (bb.max.z - bb.min.z) / 2,
        ),
      });
    }

    const edges = new THREE.EdgesGeometry(geo, part.inSphere ? 55 : 25);
    const entry = { name: part.name, inSphere: part.inSphere, geo, edges };
    (part.inSphere ? sphere : body).push(entry);
  }
  return { body, sphere, supports, sphereCenter };
}

// Decoding plus edge-building is a visible stall on the main thread, so it runs
// once per page, in idle time right after this chunk loads, and every remount
// of the canvas reuses it. Geometry disposed with an old canvas re-uploads into
// the next one.
let towerPartsCache: TowerParts | null = null;
const getTowerParts = () => (towerPartsCache ??= buildTowerParts());

if (typeof window !== "undefined") {
  if ("requestIdleCallback" in window) {
    window.requestIdleCallback(getTowerParts);
  } else {
    setTimeout(getTowerParts, 200);
  }
}

// Curtain-wall pane maps for the glass: each pane a slightly different navy
// (real glazing never matches perfectly) framed by aluminium mullions, plus a
// per-pane roughness so neighbouring panes blur the reflection differently.
// The wall only needs u, so both maps are a single pixel row.
function makeGlassMaps(): {
  color: THREE.CanvasTexture;
  rough: THREE.CanvasTexture;
} {
  const W = 4096; // wide so a 1px mullion is a hairline on the drum
  const colorCanvas = document.createElement("canvas");
  const roughCanvas = document.createElement("canvas");
  colorCanvas.width = roughCanvas.width = W;
  colorCanvas.height = roughCanvas.height = 1;
  const c = colorCanvas.getContext("2d")!;
  const r = roughCanvas.getContext("2d")!;
  const rand = seededRandom(1985);
  const paneW = W / GLASS_PANES;

  for (let p = 0; p < GLASS_PANES; p++) {
    const x0 = Math.round(p * paneW);
    const x1 = Math.round((p + 1) * paneW);
    c.fillStyle = `hsl(${206 + rand() * 6} 55% ${28 + rand() * 6}%)`;
    c.fillRect(x0, 0, x1 - x0, 1);
    const g = Math.round(12 + rand() * 38); // roughness ~0.05–0.2
    r.fillStyle = `rgb(${g},${g},${g})`;
    r.fillRect(x0, 0, x1 - x0, 1);
    // Mullion on the pane's leading edge, heavier on the facet corners.
    const w = p % 2 === 0 ? 2 : 1;
    c.fillStyle = "#9aa3ad";
    c.fillRect(x0, 0, w, 1);
    r.fillStyle = "rgb(110,110,110)";
    r.fillRect(x0, 0, w, 1);
  }

  const color = new THREE.CanvasTexture(colorCanvas);
  color.colorSpace = THREE.SRGBColorSpace;
  const rough = new THREE.CanvasTexture(roughCanvas);
  for (const t of [color, rough]) {
    t.wrapS = THREE.RepeatWrapping; // seam faces run u past 1
    t.anisotropy = 4;
  }
  return { color, rough };
}

// Equirect sky the glass reflects: the section's lavender/pink wash up top, a
// bright horizon with a hazy skyline, and dark ground below. Each flat drum
// facet catches a different slice of it, like the panes of a real tower.
function makeSkyEnv(): THREE.CanvasTexture {
  const W = 512;
  const H = 256;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;

  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#9d93d8");
  sky.addColorStop(0.3, "#d9b8e0");
  sky.addColorStop(0.46, "#f7dfe6");
  sky.addColorStop(0.5, "#fff4ec");
  sky.addColorStop(0.53, "#6e6670");
  sky.addColorStop(1, "#1e1b20");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);

  const rand = seededRandom(214);
  for (let i = 0; i < 12; i++) {
    const x = rand() * W;
    const y = H * (0.1 + rand() * 0.3);
    const rad = 25 + rand() * 50;
    const cloud = ctx.createRadialGradient(x, y, 0, x, y, rad);
    cloud.addColorStop(0, "rgba(255,250,252,0.5)");
    cloud.addColorStop(1, "rgba(255,250,252,0)");
    ctx.fillStyle = cloud;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }

  ctx.fillStyle = "rgba(70,62,84,0.7)";
  for (let x = 0; x < W;) {
    const w = 6 + rand() * 18;
    const h = 4 + rand() * rand() * 30;
    ctx.fillRect(x, H * 0.5 - h, w, h);
    x += w + rand() * 6;
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Junction points between lattice bars — extracted at generation time by
// clustering the sphere's vertices, so a white dot lands at every connector.
// Takes the sphere's recentre offset so the dots ride the spinning lattice.
function decodeLatticeNodes(center: [number, number]): Float32Array {
  const buf = b64ToArrayBuffer(LATTICE_NODES);
  const q = new Int16Array(buf);
  const out = new Float32Array(q.length);
  const { min, scale } = TOWER_BOUNDS;
  for (let i = 0; i < q.length; i++) {
    const axis = i % 3;
    const off = axis === 0 ? center[0] : axis === 2 ? center[1] : 0;
    out[i] = ((q[i] + 32768) / QUANT_MAX) * scale + min[axis] - off;
  }
  return out;
}

// Shared toon ramp — three hard steps keeps the flat illustration shading.
function useToonRamp() {
  return useMemo(() => {
    const ramp = new THREE.DataTexture(
      new Uint8Array([80, 170, 255]),
      3,
      1,
      THREE.RedFormat,
    );
    ramp.minFilter = THREE.NearestFilter;
    ramp.magFilter = THREE.NearestFilter;
    ramp.needsUpdate = true;
    return ramp;
  }, []);
}

// Soft round glow for a shining dot: a bright core falling off to nothing,
// white so SHINE_COLOR tints it.
function makeShineTexture(): THREE.CanvasTexture {
  const S = 64;
  const c = S / 2;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext("2d")!;
  const glow = ctx.createRadialGradient(c, c, 0, c, c, c);
  glow.addColorStop(0, "rgba(255,255,255,0.75)");
  glow.addColorStop(0.15, "rgba(255,255,255,0.6)");
  glow.addColorStop(0.4, "rgba(255,255,255,0.3)");
  glow.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, S, S);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// The lattice ball: the GLB's PlatonicSphere mesh with slightly transparent
// toon bars plus white dots on every junction, a visible one now and then
// shining. Rides globeRef so it can counter-rotate against the sponsor ring.
function LatticeBall({
  sphere,
  nodes,
  ramp,
}: {
  sphere: TowerPart[];
  nodes: Float32Array;
  ramp: THREE.DataTexture;
}) {
  const nodesRef = useRef<THREE.InstancedMesh>(null);
  const shineRefs = useRef<(THREE.Sprite | null)[]>([]);
  // Per pool slot: when its shine started (-1 = free) and which dot it's on.
  const shineSlots = useRef(
    Array.from({ length: SHINE_POOL }, () => ({ start: -1, node: 0 })),
  );

  const mats = useMemo(
    () => ({
      lattice: new THREE.MeshToonMaterial({
        color: COLORS.lattice,
        gradientMap: ramp,
        transparent: true,
        opacity: SPHERE_OPACITY,
      }),
      edge: new THREE.LineBasicMaterial({
        color: COLORS.latticeEdge,
        transparent: true,
      }),
      node: new THREE.MeshBasicMaterial({
        color: "#ffffff",
        transparent: true,
      }),
    }),
    [ramp],
  );

  const shine = useMemo(() => {
    const texture = makeShineTexture();
    const materials = Array.from(
      { length: SHINE_POOL },
      () =>
        new THREE.SpriteMaterial({
          map: texture,
          color: SHINE_COLOR,
          transparent: true,
          depthWrite: false,
          opacity: 0,
        }),
    );
    return { texture, materials };
  }, []);
  useEffect(
    () => () => {
      shine.texture.dispose();
      shine.materials.forEach((m) => m.dispose());
    },
    [shine],
  );

  // The ball's middle in local space, to tell camera-facing dots from ones
  // on the far side.
  const ballCenterY = useMemo(() => {
    let sum = 0;
    for (let i = 1; i < nodes.length; i += 3) sum += nodes[i];
    return sum / (nodes.length / 3);
  }, [nodes]);

  const nodeGeo = useMemo(
    () => new THREE.SphereGeometry(NODE_RADIUS, 8, 6),
    [],
  );

  useEffect(
    () => () => {
      Object.values(mats).forEach((m) => m.dispose());
      nodeGeo.dispose();
    },
    [mats, nodeGeo],
  );

  useEffect(() => {
    const m = new THREE.Matrix4();
    const color = new THREE.Color();
    const rand = seededRandom(2026);
    const pick = () => {
      const r = rand();
      let acc = 0;
      for (let i = 0; i < NODE_COLOR_WEIGHTS.length; i++) {
        acc += NODE_COLOR_WEIGHTS[i];
        if (r <= acc) return NODE_COLORS[i];
      }
      return NODE_COLORS[0];
    };
    for (let i = 0; i < nodes.length / 3; i++) {
      m.makeTranslation(nodes[i * 3], nodes[i * 3 + 1], nodes[i * 3 + 2]);
      nodesRef.current?.setMatrixAt(i, m);
      nodesRef.current?.setColorAt(i, color.set(pick()));
    }
    if (nodesRef.current) {
      nodesRef.current.instanceMatrix.needsUpdate = true;
      if (nodesRef.current.instanceColor) {
        nodesRef.current.instanceColor.needsUpdate = true;
      }
    }
  }, [nodes]);

  useFrame(({ clock, camera }, delta) => {
    const mesh = nodesRef.current;
    if (!mesh) return;
    const t = clock.elapsedTime;
    const slots = shineSlots.current;

    const free = slots.find((slot) => slot.start < 0);
    if (
      free &&
      Math.random() < TWINKLES_PER_SECOND * Math.min(delta, MAX_FRAME_DELTA)
    ) {
      // Try a few random dots; take the first on the near side and in frame.
      const center = mesh.localToWorld(new THREE.Vector3(0, ballCenterY, 0));
      const toCam = camera.position.clone().sub(center).normalize();
      const dot = new THREE.Vector3();
      for (let tries = 0; tries < 12; tries++) {
        const i = Math.floor(Math.random() * (nodes.length / 3));
        mesh.localToWorld(
          dot.set(nodes[i * 3], nodes[i * 3 + 1], nodes[i * 3 + 2]),
        );
        const facing = dot.clone().sub(center).normalize().dot(toCam) > 0.3;
        const ndc = dot.project(camera);
        if (facing && Math.abs(ndc.x) < 0.9 && Math.abs(ndc.y) < 0.9) {
          free.start = t;
          free.node = i;
          break;
        }
      }
    }

    slots.forEach((slot, k) => {
      const sprite = shineRefs.current[k];
      if (!sprite) return;
      const p = slot.start < 0 ? 1 : (t - slot.start) / TWINKLE_DURATION;
      if (p >= 1) {
        slot.start = -1;
        sprite.visible = false;
        return;
      }
      const bloom = Math.sin(Math.PI * p);
      const i = slot.node;
      sprite.visible = true;
      sprite.position.set(nodes[i * 3], nodes[i * 3 + 1], nodes[i * 3 + 2]);
      sprite.scale.setScalar(SHINE_SIZE * (0.5 + 0.5 * bloom));
      (sprite.material as THREE.SpriteMaterial).opacity = bloom * bloom;
    });
  });

  return (
    <>
      {sphere.map((p) => (
        <mesh
          key={p.name}
          geometry={p.geo}
          material={mats.lattice}
          renderOrder={3}
        >
          <lineSegments
            geometry={p.edges}
            material={mats.edge}
            renderOrder={3}
          />
        </mesh>
      ))}
      <instancedMesh
        ref={nodesRef}
        args={[nodeGeo, mats.node, nodes.length / 3]}
        renderOrder={3}
      />
      {shine.materials.map((material, k) => (
        <sprite
          key={k}
          ref={(el) => {
            shineRefs.current[k] = el;
          }}
          material={material}
          visible={false}
          // Drawn before the dots (order 3) so each dot stays crisp on its glow.
          renderOrder={2.5}
        />
      ))}
    </>
  );
}

// Body meshes — columns, drum trim, base toon shaded with ink outlines; the
// drum's window wall is reflective PBR glass.
function TowerBody({
  body,
  ramp,
}: {
  body: TowerPart[];
  ramp: THREE.DataTexture;
}) {
  const mats = useMemo(() => {
    const glassMaps = makeGlassMaps();
    const skyEnv = makeSkyEnv();
    return {
      column: new THREE.MeshToonMaterial({
        color: COLORS.column,
        gradientMap: ramp,
      }),
      drumTrim: new THREE.MeshToonMaterial({
        color: COLORS.drumTrim,
        gradientMap: ramp,
      }),
      // Tinted reflective glass: the metalness tints the sky reflection navy,
      // the clearcoat adds the bright fresnel sheen toward the drum's edges.
      glass: new THREE.MeshPhysicalMaterial({
        color: "#ffffff",
        map: glassMaps.color,
        roughness: 1, // scaled per pane by roughnessMap
        roughnessMap: glassMaps.rough,
        metalness: 0.6,
        envMap: skyEnv,
        envMapIntensity: 1.1,
        clearcoat: 1,
        clearcoatRoughness: 0.03,
      }),
      base: new THREE.MeshToonMaterial({
        color: COLORS.base,
        gradientMap: ramp,
      }),
      edge: new THREE.LineBasicMaterial({ color: COLORS.ink }),
      glassColor: glassMaps.color,
      glassRough: glassMaps.rough,
      skyEnv,
    };
  }, [ramp]);
  useEffect(
    () => () => {
      Object.values(mats).forEach((m) => m.dispose());
    },
    [mats],
  );

  const matFor = (name: string) =>
    /support/i.test(name)
      ? mats.column
      : /mainroom.*_glass$/i.test(name)
        ? mats.glass
        : /mainroom/i.test(name)
          ? mats.drumTrim
          : mats.base;

  return (
    <>
      {body.map((p) => (
        <mesh key={p.name} geometry={p.geo} material={matFor(p.name)}>
          <lineSegments geometry={p.edges} material={mats.edge} />
        </mesh>
      ))}
    </>
  );
}

// Horizontal struts tying the three column shafts together — the real
// tower's legs are braced this way. Cylinders span each pair of supports,
// end points pulled 3/4 of the way into each column surface. All of them are
// merged into one mesh and one outline: two draw calls instead of two a strut.
function ConnectorBars({
  supports,
  ramp,
}: {
  supports: SupportInfo[];
  ramp: THREE.DataTexture;
}) {
  const mats = useMemo(
    () => ({
      brace: new THREE.MeshToonMaterial({
        color: COLORS.columnBrace,
        gradientMap: ramp,
      }),
      edge: new THREE.LineBasicMaterial({ color: COLORS.ink }),
    }),
    [ramp],
  );
  useEffect(
    () => () => {
      Object.values(mats).forEach((m) => m.dispose());
    },
    [mats],
  );

  const bars = useMemo(() => {
    const list: THREE.CylinderGeometry[] = [];
    if (supports.length < 2) return null;
    const pairs: [number, number][] = [
      [0, 1],
      [1, 2 % supports.length],
      [0, 2 % supports.length],
    ];
    for (const [ia, ib] of pairs) {
      const A = supports[ia];
      const B = supports[ib];
      const y0 = Math.max(A.yMin, B.yMin) + 5;
      const y1 = Math.min(A.yMax, B.yMax) - 5;
      if (y1 - y0 < 8) continue;
      const dx = B.cx - A.cx;
      const dz = B.cz - A.cz;
      const dist = Math.hypot(dx, dz);
      const dirX = dx / dist;
      const dirZ = dz / dist;
      const count = Math.max(3, Math.round((y1 - y0) / 8));
      for (let k = 0; k < count; k++) {
        const y = y0 + ((y1 - y0) * (k + 0.5)) / count;
        const ax = A.cx + dirX * A.radius * 0.75;
        const az = A.cz + dirZ * A.radius * 0.75;
        const bx = B.cx - dirX * B.radius * 0.75;
        const bz = B.cz - dirZ * B.radius * 0.75;
        const len = Math.hypot(bx - ax, bz - az);
        const geo = new THREE.CylinderGeometry(0.55, 0.55, len, 8);
        geo.rotateZ(Math.PI / 2); // lie along +X
        geo.rotateY(-Math.atan2(bz - az, bx - ax));
        geo.translate((ax + bx) / 2, y, (az + bz) / 2);
        list.push(geo);
      }
    }
    if (!list.length) return null;
    const geo = mergeGeometries(list);
    list.forEach((g) => g.dispose());
    return { geo, edges: new THREE.EdgesGeometry(geo, 25) };
  }, [supports]);

  useEffect(
    () => () => {
      bars?.geo.dispose();
      bars?.edges.dispose();
    },
    [bars],
  );

  if (!bars) return null;

  return (
    <mesh geometry={bars.geo} material={mats.brace}>
      <lineSegments geometry={bars.edges} material={mats.edge} />
    </mesh>
  );
}

// ── Tower model ─────────────────────────────────────────────
function TowerModel({ sponsors }: TowerSceneProps) {
  const globeRef = useRef<THREE.Group>(null);
  const sponsorGroupRef = useRef<THREE.Group>(null);
  const rotation = useRef(0);

  const validSponsors = useMemo(
    () => sponsors.filter((s) => s.logo),
    [sponsors],
  );
  const logoUrls = useMemo(
    () => validSponsors.map((s) => logoTextureUrl(s.logo!)),
    [validSponsors],
  );

  // Batch-load all textures to get real aspect ratios BEFORE placement.
  const textures = useCappedTextures(logoUrls);

  // Static layout of slots
  const placements = useMemo(() => generateSlots(), []);

  const { body, sphere, supports, sphereCenter } = getTowerParts();
  const ramp = useToonRamp();
  const latticeNodes = useMemo(
    () => decodeLatticeNodes(sphereCenter),
    [sphereCenter],
  );

  useEffect(
    () => () => {
      [...body, ...sphere].forEach((p) => {
        p.geo.dispose();
        p.edges.dispose();
      });
    },
    [body, sphere],
  );

  // A steady turn: the logo ring one way, the ball half as fast the other.
  useFrame((_, delta) => {
    // The canvas stops rendering while off-screen. Clamp the first frame after
    // it resumes so elapsed off-screen time cannot become a rotation burst.
    rotation.current += Math.min(delta, MAX_FRAME_DELTA) * AUTO_ROTATION_SPEED;
    if (sponsorGroupRef.current) {
      sponsorGroupRef.current.rotation.y = rotation.current;
    }
    if (globeRef.current) {
      globeRef.current.rotation.y = -rotation.current * 0.5;
    }
  });

  return (
    <group>
      {/* Model normalized like the old GLB pipeline: 420 tall, centered, rotated */}
      <group
        scale={[NORM_SCALE, NORM_SCALE, NORM_SCALE]}
        position={[0, -CENTER_Y, 0]}
        rotation={[0, Math.PI + THREE.MathUtils.degToRad(10), 0]}
      >
        <TowerBody body={body} ramp={ramp} />
        <ConnectorBars supports={supports} ramp={ramp} />
        <group ref={globeRef}>
          {/* renderOrder 3 puts the lattice in front of the logos (order 2) */}
          <LatticeBall
            sphere={sphere}
            nodes={latticeNodes}
            ramp={ramp}
          />
        </group>
      </group>

      {/* The drum is ~2 units off-axis in the model; shift the logo ring over */}
      <group ref={sponsorGroupRef} position={[2.3, 0, 0]}>
        {textures &&
          placements.map((placement, i) => (
            <SponsorLogo
              key={`slot-${i}`}
              placement={placement}
              textures={textures}
              groupRotationRef={rotation}
              totalSponsors={validSponsors.length}
            />
          ))}
      </group>
    </group>
  );
}

// ── Camera fit (world units) ──
// The ball is the top of the model, so its crown is the model's top edge.
const BALL_TOP_Y = MODEL_HEIGHT / 2;

// The tower's fade: the legs run solid to just above the "Sponsors" word and
// are gone at the top of its letters. The word is pinned to the viewport, so
// the line is measured from the screen's top: 100vh, less the word's offset,
// less the letters (their tops sit a quarter of the type size into the
// one-line box), less --tower-top (how far down the screen the canvas starts,
// which Sponsors scrubs to 0 as the column pins).
const FADE_END = `calc(100vh - var(--tower-top, 0px) - ${SECTION_GRADIENT_LABEL.bottom} - ${SECTION_GRADIENT_LABEL.size} * 0.75)`;
const TOWER_MASK = `linear-gradient(to bottom, black calc(${FADE_END} - 5vh), transparent ${FADE_END})`;

// ── Camera rig ──────────────────────────────────────────────
// A fixed shot with the globe fitted to the canvas, refitted only on resize.
// The camera is read through get() rather than taken from useThree directly:
// it is three.js state this sets, not React state.
function CameraRig() {
  const get = useThree((state) => state.get);
  const width = useThree((state) => state.size.width);
  const height = useThree((state) => state.size.height);

  useEffect(() => {
    const { camera, invalidate } = get();
    const cam = camera as THREE.PerspectiveCamera;
    const vFov = THREE.MathUtils.degToRad(cam.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * (width / height));
    const distance =
      (TOWER_CAMERA.globeBoundingRadius / Math.sin(Math.min(vFov, hFov) / 2)) *
      TOWER_CAMERA.fitOffset;
    // Aim so the crown lands at the configured fraction down the frame.
    const halfHeight = distance * Math.tan(vFov / 2);
    const y = BALL_TOP_Y - halfHeight * (1 - 2 * TOWER_CAMERA.ballTopMargin);

    cam.near = distance / 100;
    cam.far = distance * 3;
    cam.position.set(0, y, distance);
    cam.lookAt(0, y, 0);
    cam.updateProjectionMatrix();
    invalidate();
  }, [get, width, height]);

  return null;
}

// ── Capped render ───────────────────────────────────────────
// The tower turns slowly, so 30fps is plenty, and it is half a 60Hz display's
// GPU work and a quarter of a 120Hz one's.
const RENDER_FPS = 30;

/**
 * A positive useFrame priority takes rendering over from r3f, so this draws at
 * most RENDER_FPS frames a second. Every other useFrame still runs each display
 * frame, so the motion itself keeps its speed.
 *
 * It also holds the first draw until the scene's shaders have compiled in the
 * background (KHR_parallel_shader_compile), so mounting the canvas ahead of the
 * section does not freeze the page mid-scroll while they build.
 */
function CappedRender() {
  const lastRender = useRef(-Infinity);
  const isCompiled = useRef(false);
  const get = useThree((state) => state.get);

  useEffect(() => {
    let cancelled = false;
    const { gl, scene, camera } = get();
    gl.compileAsync(scene, camera)
      .catch(() => undefined) // a failed precompile only costs the old stall
      .then(() => {
        if (cancelled) return;
        isCompiled.current = true;
        get().invalidate(); // "demand" mode needs asking for the first frame
      });
    return () => {
      cancelled = true;
    };
  }, [get]);

  useFrame(({ gl, scene, camera, frameloop }) => {
    if (!isCompiled.current) return;
    const now = performance.now();
    // Throttle only the running loop. An off-screen "demand" frame is a one-off
    // (the logos arriving, say) and skipping it would leave them to be drawn
    // for the first time on screen. A few ms of slack so a frame landing a
    // hair early is not pushed a whole refresh later.
    if (
      frameloop === "always" &&
      now - lastRender.current < 1000 / RENDER_FPS - 4
    ) {
      return;
    }
    lastRender.current = now;
    gl.render(scene, camera);
  }, 1);

  return null;
}

// ── Exported component ──────────────────────────────────────
interface ReunionTowerProps {
  sponsors: SponsorData[];
}

export default function ReunionTower({ sponsors }: ReunionTowerProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  const isMobile = useIsMobile();

  // Starting the scene takes a while: GPU context, shader compiles, the glass's
  // environment map, the first upload — the better part of a second in a
  // production build, several in dev. That is a time, but the look-ahead is a
  // distance, and a screen and a half went by faster than that on any brisk
  // scroll through History, so the tower arrived blank. Five screens starts it
  // as History begins. Once mounted it stays: off screen it draws nothing, and
  // tearing it down meant paying the start-up again on every way back in.
  const isNearViewport = useNearViewport(wrapperRef, "500%");
  const [shouldMountCanvas, setShouldMountCanvas] = useState(false);
  if (isNearViewport && !shouldMountCanvas) setShouldMountCanvas(true);

  // Render frames only while the tower is on screen
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const observer = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { rootMargin: "25%" },
    );
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={wrapperRef} className="h-full w-full">
      {shouldMountCanvas && (
        <Canvas
          // Phones get no MSAA and 1x pixels; desktop gets a little extra
          // resolution so the ink outlines stay crisp.
          dpr={isMobile ? 1 : [1, 1.5]}
          // No tone mapping, so COLORS render as the exact hex values
          flat
          gl={{
            antialias: !isMobile,
            alpha: true,
            // Decorative and capped at 30fps: no reason to wake a laptop's
            // discrete GPU, which stalls context creation and drains battery.
            powerPreference: "default",
            stencil: false,
            depth: true,
          }}
          camera={{ fov: 55 }} // placed and fitted by CameraRig
          style={{ maskImage: TOWER_MASK, WebkitMaskImage: TOWER_MASK }}
          // "demand" still draws the frame it mounts with, so shaders compile
          // and buffers upload off-screen instead of as the tower arrives.
          frameloop={inView ? "always" : "demand"}
          // r3f re-measures the canvas on every scroll pause by default, and a
          // new position re-renders the scene even off screen. Nothing here
          // needs it: the scene takes no pointer input.
          resize={{ scroll: false }}
        >
          {/* Hemisphere wash + warm key light for the toon shading */}
          <hemisphereLight args={["#ffffff", "#776f60", 1.1]} />
          <directionalLight position={[-120, 200, 160]} intensity={1.6} />
          <directionalLight
            position={[140, 40, -100]}
            intensity={0.5}
            color="#bfd4e0"
          />

          <TowerModel sponsors={sponsors} />

          <CameraRig />
          <CappedRender />
        </Canvas>
      )}
    </div>
  );
}
