import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';

import { buildSceneSliceRun, resolveSceneSliceJob } from '../../../../scripts/cli/sceneSliceJob';
import { encodePngRgba, renderSceneThumbnail } from '../../../../scripts/cli/sceneThumbnail';
import { PRINTERS } from './helpers/sliceJobFixtures';

/**
 * `scene slice` has no WebGL canvas for the app's 3D capture, so it renders the
 * sliced mesh itself; without that every CLI file showed only the encoder's
 * gradient as its preview.
 */

/** Twelve triangles of an axis-aligned box. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number[] {
  const c = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return faces.flatMap((f) => f.flatMap((i) => c[i]));
}

/** Decodes the RGBA pixels of a PNG written with filter 0 (as encodePngRgba does). */
function decodePng(png: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  assert.deepStrictEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(png.buffer, png.byteOffset);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const idatLength = view.getUint32(33);
  const rows = inflateSync(png.subarray(41, 41 + idatLength));
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    assert.equal(rows[y * (width * 4 + 1)], 0, 'filter byte');
    rgba.set(rows.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
  }
  return { width, height, rgba };
}

test('the rendered preview shows model and supports on a transparent background', () => {
  const model = box(-5, -5, 5, 5, 5, 15);
  const support = box(-1, -1, 0, 1, 1, 5);
  const png = renderSceneThumbnail(new Float32Array([...model, ...support]), model.length / 9, { width: 120, height: 90 });
  assert.ok(png);
  const { width, height, rgba } = decodePng(png);
  assert.deepStrictEqual([width, height], [120, 90]);
  assert.equal(rgba[3], 0, 'corner stays transparent');
  let modelPixels = 0;
  let supportPixels = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] !== 255) continue;
    if (rgba[i + 2] > rgba[i]) modelPixels++; // blue model
    else supportPixels++; // orange supports
  }
  assert.ok(modelPixels > 500, `model pixels ${modelPixels}`);
  assert.ok(supportPixels > 20, `support pixels ${supportPixels}`);
});

test('an empty mesh gives no preview', () => {
  assert.equal(renderSceneThumbnail(new Float32Array(0), 0), null);
});

test('the PNG encoder writes the pixels it is given', () => {
  const rgba = Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 128]);
  assert.deepStrictEqual([...decodePng(encodePngRgba(2, 1, rgba)).rgba], [...rgba]);
});

test('scene slice hands the preview to the encoder like the app does', () => {
  const job = resolveSceneSliceJob({ printer: PRINTERS[0].cliPrinter() });
  const geometry = { maxZMm: 10, models: [] };
  const withPreview = buildSceneSliceRun(job, { ...geometry, thumbnailPngBase64: 'iVBORw0KGgo=' }, 'positions.bin', 'out', 'job.json');
  assert.equal(JSON.parse(withPreview.jobJson!).export_thumbnail_png_base64, 'iVBORw0KGgo=');
  const without = buildSceneSliceRun(job, geometry, 'positions.bin', 'out', 'job.json');
  assert.equal(JSON.parse(without.jobJson!).export_thumbnail_png_base64, null);
});
