/**
 * Preview picture for `scene slice`, rendered without a GPU.
 *
 * The app captures the 3D view (WebGL) and hands it to the encoder as
 * `exportThumbnailPngBase64`; the CLI has no canvas, so without this every CLI
 * file carried only the encoder's gradient background. This draws the exact
 * mesh that gets sliced (models, supports, raft) from the front, above and to
 * the right, flat-shaded with a z-buffer, and returns a PNG with a transparent
 * background: the encoders crop the empty border and lay their own background
 * behind it, as they do with the app's capture.
 *
 * Pure TypeScript plus `node:zlib` for the PNG, so it adds no dependency.
 */

import { deflateSync } from 'node:zlib';

export interface SceneThumbnailOptions {
  /** Output width in pixels (default 800). */
  width?: number;
  /** Output height in pixels (default 600). */
  height?: number;
  /** Samples per pixel along each axis, for smooth edges (default 2). */
  supersample?: number;
}

/** Model and support colours, close to the app's viewport. */
const MODEL_RGB = [96, 165, 220] as const;
const SUPPORT_RGB = [235, 170, 60] as const;
/** Direction the camera looks from: in front (-Y), right (+X), above (+Z). */
const VIEW_FROM = normalize([1, -1.3, 1]);
/** Light from above the camera, so tops are brighter than walls. */
const LIGHT_FROM = normalize([0.6, -0.8, 1.6]);
const AMBIENT = 0.35;
/** Empty border around the mesh, as a share of the picture. */
const MARGIN = 0.04;

function normalize(v: readonly number[]): [number, number, number] {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

function cross(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/**
 * Renders the slice mesh to a PNG (RGBA, transparent background).
 *
 * `trianglesXYZ` holds nine floats per triangle; the first `modelTriangleCount`
 * triangles are model geometry, the rest supports and raft (the split the
 * slice job uses as well). Returns null for an empty mesh.
 */
export function renderSceneThumbnail(
  trianglesXYZ: Float32Array,
  modelTriangleCount: number,
  options: SceneThumbnailOptions = {},
): Uint8Array | null {
  const width = options.width ?? 800;
  const height = options.height ?? 600;
  const ss = Math.max(1, Math.round(options.supersample ?? 2));
  const triangleCount = Math.floor(trianglesXYZ.length / 9);
  if (triangleCount === 0) return null;

  // Camera basis: screen right, screen up, and depth towards the viewer
  const forward = [-VIEW_FROM[0], -VIEW_FROM[1], -VIEW_FROM[2]];
  const right = normalize(cross(forward, [0, 0, 1]));
  const up = cross(right, forward);

  // Fit the projected mesh into the picture
  let minU = Infinity; let maxU = -Infinity; let minV = Infinity; let maxV = -Infinity;
  for (let i = 0; i < trianglesXYZ.length; i += 3) {
    const x = trianglesXYZ[i]; const y = trianglesXYZ[i + 1]; const z = trianglesXYZ[i + 2];
    const u = x * right[0] + y * right[1] + z * right[2];
    const v = x * up[0] + y * up[1] + z * up[2];
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
  }
  const bufferW = width * ss;
  const bufferH = height * ss;
  const scale = Math.min(
    (bufferW * (1 - 2 * MARGIN)) / Math.max(maxU - minU, 1e-6),
    (bufferH * (1 - 2 * MARGIN)) / Math.max(maxV - minV, 1e-6),
  );
  const offsetU = bufferW / 2 - ((minU + maxU) / 2) * scale;
  const offsetV = bufferH / 2 + ((minV + maxV) / 2) * scale;

  const depth = new Float32Array(bufferW * bufferH).fill(-Infinity);
  const colour = new Uint8Array(bufferW * bufferH * 3);
  const sx = [0, 0, 0]; const sy = [0, 0, 0]; const sz = [0, 0, 0];

  for (let t = 0; t < triangleCount; t++) {
    const base = t * 9;
    for (let k = 0; k < 3; k++) {
      const x = trianglesXYZ[base + k * 3]; const y = trianglesXYZ[base + k * 3 + 1]; const z = trianglesXYZ[base + k * 3 + 2];
      sx[k] = (x * right[0] + y * right[1] + z * right[2]) * scale + offsetU;
      sy[k] = offsetV - (x * up[0] + y * up[1] + z * up[2]) * scale; // image y points down
      sz[k] = -(x * forward[0] + y * forward[1] + z * forward[2]); // larger = closer
    }
    const area = (sx[1] - sx[0]) * (sy[2] - sy[0]) - (sx[2] - sx[0]) * (sy[1] - sy[0]);
    if (Math.abs(area) < 1e-9) continue;

    // Flat shading from the face normal; both sides lit, mesh winding is not trusted
    const e1 = [trianglesXYZ[base + 3] - trianglesXYZ[base], trianglesXYZ[base + 4] - trianglesXYZ[base + 1], trianglesXYZ[base + 5] - trianglesXYZ[base + 2]];
    const e2 = [trianglesXYZ[base + 6] - trianglesXYZ[base], trianglesXYZ[base + 7] - trianglesXYZ[base + 1], trianglesXYZ[base + 8] - trianglesXYZ[base + 2]];
    const normal = normalize(cross(e1, e2));
    const light = AMBIENT + (1 - AMBIENT) * Math.abs(normal[0] * LIGHT_FROM[0] + normal[1] * LIGHT_FROM[1] + normal[2] * LIGHT_FROM[2]);
    const rgb = t < modelTriangleCount ? MODEL_RGB : SUPPORT_RGB;
    const r = Math.min(255, rgb[0] * light); const g = Math.min(255, rgb[1] * light); const b = Math.min(255, rgb[2] * light);

    const x0 = Math.max(0, Math.floor(Math.min(sx[0], sx[1], sx[2])));
    const x1 = Math.min(bufferW - 1, Math.ceil(Math.max(sx[0], sx[1], sx[2])));
    const y0 = Math.max(0, Math.floor(Math.min(sy[0], sy[1], sy[2])));
    const y1 = Math.min(bufferH - 1, Math.ceil(Math.max(sy[0], sy[1], sy[2])));
    const inv = 1 / area;
    for (let py = y0; py <= y1; py++) {
      const cy = py + 0.5;
      for (let px = x0; px <= x1; px++) {
        const cx = px + 0.5;
        const w0 = ((sx[1] - cx) * (sy[2] - cy) - (sx[2] - cx) * (sy[1] - cy)) * inv;
        const w1 = ((sx[2] - cx) * (sy[0] - cy) - (sx[0] - cx) * (sy[2] - cy)) * inv;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * sz[0] + w1 * sz[1] + w2 * sz[2];
        const index = py * bufferW + px;
        if (z <= depth[index]) continue;
        depth[index] = z;
        colour[index * 3] = r; colour[index * 3 + 1] = g; colour[index * 3 + 2] = b;
      }
    }
  }

  // Average each ss x ss block: covered samples give the colour, their share the alpha
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let covered = 0; let r = 0; let g = 0; let b = 0;
      for (let j = 0; j < ss; j++) {
        for (let i = 0; i < ss; i++) {
          const index = (y * ss + j) * bufferW + (x * ss + i);
          if (depth[index] === -Infinity) continue;
          covered++;
          r += colour[index * 3]; g += colour[index * 3 + 1]; b += colour[index * 3 + 2];
        }
      }
      if (covered === 0) continue;
      const out = (y * width + x) * 4;
      rgba[out] = Math.round(r / covered);
      rgba[out + 1] = Math.round(g / covered);
      rgba[out + 2] = Math.round(b / covered);
      rgba[out + 3] = Math.round((covered / (ss * ss)) * 255);
    }
  }
  return encodePngRgba(width, height, rgba);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 as PNG chunks need it. */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Builds one PNG chunk: length, type, data, CRC over type and data. */
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

/** Encodes 8-bit RGBA pixels (row-major) as a PNG file. */
export function encodePngRgba(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header[8] = 8; // bit depth
  header[9] = 6; // colour type RGBA
  const rows = new Uint8Array(height * (width * 4 + 1)); // filter byte 0 (none) before each row
  for (let y = 0; y < height; y++) {
    rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', new Uint8Array(deflateSync(rows))),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) { png.set(part, offset); offset += part.length; }
  return png;
}
