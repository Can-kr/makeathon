// Generates zoomed, grid-labeled tiles of public/seoul-metro-map.jpg for manual coordinate reading.
import sharp from "sharp";
import fs from "fs";
import path from "path";

const IMG = path.join(process.cwd(), "public", "seoul-metro-map.jpg");
const OUT_DIR = process.argv[2] || "tiles";
fs.mkdirSync(OUT_DIR, { recursive: true });

const SIZE = 2000;
const TILE = 400; // original-px tile size
const OVERLAP = 40;
const SCALE = 2.5; // display scale factor
const GRID = 50; // grid line spacing in original px

async function makeTile(x0, y0) {
  const w = Math.min(TILE + OVERLAP, SIZE - x0);
  const h = Math.min(TILE + OVERLAP, SIZE - y0);
  const dispW = Math.round(w * SCALE);
  const dispH = Math.round(h * SCALE);

  let svgLines = "";
  for (let gx = Math.ceil(x0 / GRID) * GRID; gx <= x0 + w; gx += GRID) {
    const dx = (gx - x0) * SCALE;
    const major = gx % 200 === 0;
    svgLines += `<line x1="${dx}" y1="0" x2="${dx}" y2="${dispH}" stroke="${major ? "red" : "rgba(255,0,0,0.35)"}" stroke-width="${major ? 1.5 : 0.5}"/>`;
    if (major) svgLines += `<text x="${dx + 2}" y="14" font-size="14" fill="red">${gx}</text>`;
  }
  for (let gy = Math.ceil(y0 / GRID) * GRID; gy <= y0 + h; gy += GRID) {
    const dy = (gy - y0) * SCALE;
    const major = gy % 200 === 0;
    svgLines += `<line x1="0" y1="${dy}" x2="${dispW}" y2="${dy}" stroke="${major ? "red" : "rgba(255,0,0,0.35)"}" stroke-width="${major ? 1.5 : 0.5}"/>`;
    if (major) svgLines += `<text x="2" y="${dy - 2}" font-size="14" fill="red">${gy}</text>`;
  }
  const svg = `<svg width="${dispW}" height="${dispH}" xmlns="http://www.w3.org/2000/svg">${svgLines}</svg>`;

  const base = sharp(IMG).extract({ left: x0, top: y0, width: w, height: h }).resize(dispW, dispH, { kernel: "nearest" });
  await base
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .toFile(path.join(OUT_DIR, `tile_${x0}_${y0}.png`));
  console.log(`tile_${x0}_${y0}.png origin=(${x0},${y0}) size=${w}x${h}`);
}

const coords = [];
for (let y0 = 0; y0 < SIZE; y0 += TILE) {
  for (let x0 = 0; x0 < SIZE; x0 += TILE) {
    coords.push([x0, y0]);
  }
}

for (const [x0, y0] of coords) {
  await makeTile(x0, y0);
}
