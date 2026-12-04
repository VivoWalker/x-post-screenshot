const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "png-stitch.js"), "utf8");
const Stitcher = vm.runInNewContext(source, {
  // Exercise real dimension calculations without allocating up to 100M pixels.
  document: { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) }
});

function dimensionsFor(width, height, dpr) {
  const viewportWidth = 8 * Math.ceil((width + 16) / 8);
  const viewportHeight = 800;
  const stitcher = new Stitcher();
  stitcher.begin({ width, height });
  stitcher.initializeCanvas({
    naturalWidth: viewportWidth * dpr,
    naturalHeight: viewportHeight * dpr
  }, { viewportWidth, viewportHeight });
  return [stitcher.job.canvas.width, stitcher.job.canvas.height];
}

test("PNG canvas uses at most 100 million pixels after integer rounding", () => {
  const [width, height] = dimensionsFor(2500.25, 2500, 4);
  assert.ok(width * height <= 100_000_000, `${width} × ${height} exceeds the pixel cap`);
});

test("PNG sizes respect both side and area limits across dimensions and DPRs", () => {
  for (const dpr of [0.75, 1, 1.125, 1.25, 1.5, 2, 3, 4]) {
    for (const rawWidth of [0.125, 1, 300, 6250, 6250.25, 9999.5, 10001, 12500, 15999.75, 16000, 16000.25, 32000]) {
      const boundary = Math.min(16000, 100_000_000 / rawWidth);
      for (const rawHeight of [0.125, 1, 800, boundary - 1, boundary - 0.25, boundary, boundary + 0.25, boundary + 1, 32000]) {
        const cssWidth = rawWidth / dpr;
        const cssHeight = rawHeight / dpr;
        const [width, height] = dimensionsFor(cssWidth, cssHeight, dpr);
        const description = `${cssWidth} × ${cssHeight} at DPR ${dpr} produced ${width} × ${height}`;
        assert.ok(Number.isInteger(width) && width >= 1 && width <= 16000, description);
        assert.ok(Number.isInteger(height) && height >= 1 && height <= 16000, description);
        assert.ok(width * height <= 100_000_000, description);
        // A shared scale may round each axis by at most one pixel.
        assert.ok(Math.abs(width * cssHeight - height * cssWidth) <= cssWidth + cssHeight + 0.001, description);
      }
    }
  }
});

test("PNG sizes keep the original screenshot resolution when the rounded dimensions fit", () => {
  for (let width = 79.75; width <= 1200; width += 137.5) {
    for (let height = 19.25; height <= 4800; height += 311.25) {
      for (const dpr of [1, 1.125, 1.5, 2, 2.75]) {
        assert.deepEqual(dimensionsFor(width, height, dpr), [Math.ceil(width * dpr), Math.ceil(height * dpr)]);
      }
    }
  }
});
