// Renders every eval case as a "hand-drawn" 512×512 PNG (wobbly strokes on paper), plus cases.json.
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { buildCases, type Case } from "./payloads";

const OUT = path.join(import.meta.dirname, "cases");
const COLORS = ["#2b2118", "#d9622b", "#3b82c4", "#4f9d4f", "#8e5bb5", "#d94f7a", "#8a5a33"];

function rng(seed: number) { return () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; }; }

/** A wobbly polyline through the given points: the "hand-drawn" look. */
function wobble(pts: [number, number][], r: () => number, close = false): string {
  const all = close ? [...pts, pts[0]] : pts;
  let d = `M${all[0][0]},${all[0][1]}`;
  for (let i = 1; i < all.length; i++) {
    const [x0, y0] = all[i - 1], [x1, y1] = all[i];
    for (let s = 1; s <= 4; s++) {
      const t = s / 4;
      d += ` L${(x0 + (x1 - x0) * t + (r() - 0.5) * 5).toFixed(1)},${(y0 + (y1 - y0) * t + (r() - 0.5) * 5).toFixed(1)}`;
    }
  }
  return d;
}

function building(shape: number, r: () => number, color: string): string {
  const p = (pts: [number, number][], close = true, w = 6, fill = "none") =>
    `<path d="${wobble(pts, r, close)}" stroke="${color}" stroke-width="${w}" fill="${fill}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const door = p([[236, 440], [236, 380], [276, 380], [276, 440]], false);
  switch (shape) {
    case 0: return p([[140, 440], [140, 260], [372, 260], [372, 440]]) + p([[120, 270], [256, 150], [392, 270]], false) + door + p([[170, 300], [215, 300], [215, 345], [170, 345]]);
    case 1: return p([[200, 440], [200, 170], [312, 170], [312, 440]]) + p([[185, 180], [256, 70], [327, 180]], false) + door + p([[235, 220], [277, 220], [277, 260], [235, 260]]);
    case 2: return p([[110, 440], [110, 250], [402, 250], [402, 440]]) + p([[100, 250], [130, 200], [382, 200], [412, 250]], false) + door + p([[140, 290], [210, 290], [210, 350], [140, 350]]) + p([[300, 290], [370, 290], [370, 350], [300, 350]]);
    case 3: return p([[150, 440], [150, 230], [362, 230], [362, 440]]) + p([[150, 230], [150, 200], [180, 200], [180, 230], [210, 230], [210, 200], [240, 200], [240, 230], [270, 230], [270, 200], [300, 200], [300, 230], [330, 230], [330, 200], [362, 200], [362, 230]], false) + door;
    case 4: return p([[215, 440], [230, 160], [282, 160], [297, 440]]) + p([[222, 160], [256, 110], [290, 160]], false) + p([[226, 240], [286, 240]], false, 10) + p([[222, 320], [290, 320]], false, 10) + `<circle cx="256" cy="135" r="12" fill="#e8b923"/>`;
    case 5: return p([[180, 440], [180, 380], [332, 380], [332, 440]]) + `<ellipse cx="256" cy="300" rx="70" ry="60" fill="none" stroke="${color}" stroke-width="6"/>` + `<circle cx="300" cy="240" r="30" fill="none" stroke="${color}" stroke-width="6"/>` + p([[328, 240], [360, 248], [330, 256]]);
    case 6: return `<circle cx="256" cy="220" r="110" fill="none" stroke="#4f9d4f" stroke-width="7"/>` + p([[236, 440], [240, 320], [272, 320], [276, 440]]) + p([[110, 430], [200, 430]], false) + p([[312, 430], [402, 430]], false);
    case 7: return p([[130, 440], [130, 230], [382, 230], [382, 440]]) + p([[120, 230], [140, 180], [372, 180], [392, 230]], false) + [0, 1, 2, 3, 4].map((i) => p([[140 + i * 48, 230], [164 + i * 48, 260], [188 + i * 48, 230]], false, 5)).join("") + door;
    case 8: return p([[160, 440], [160, 300], [352, 300], [352, 440]]) + p([[150, 300], [256, 200], [362, 300]], false) + p([[256, 200], [256, 140]], false) + p([[256, 140], [300, 155], [256, 170]]) + door;
    default: return p([[120, 440], [120, 320], [392, 320], [392, 440]]) + p([[160, 320], [160, 160], [240, 160], [240, 320]], false) + p([[272, 320], [272, 210], [352, 210], [352, 320]], false) + door;
  }
}

function textSvg(c: Case, r: () => number): string {
  if (!c.text) return "";
  const t = c.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const font = `font-family="Marker Felt, Comic Sans MS, sans-serif"`;
  if (c.style === "faint") return `<text x="24" y="496" font-size="15" fill="#9a9488" ${font}>${t}</text>`;
  if (c.style === "rotated") {
    const rl: string[] = [];
    for (const w of t.split(" ")) { const l = rl.at(-1); if (l && (l + " " + w).length <= 22) rl[rl.length - 1] = l + " " + w; else rl.push(w); }
    return `<g transform="rotate(-24 256 120)">` + rl.map((l, i) =>
      `<text x="256" y="${80 + i * 26}" font-size="22" text-anchor="middle" fill="#2b2118" ${font}>${l}</text>`).join("") + `</g>`;
  }
  // a hanging sign across the front, wrapped to two lines if long
  const words = t.split(" "), lines: string[] = [];
  for (const w of words) { const l = lines.at(-1); if (l && (l + " " + w).length <= 18) lines[lines.length - 1] = l + " " + w; else lines.push(w); }
  const size = lines.length > 2 ? 22 : 30;
  return `<rect x="${40 + r() * 10}" y="458" width="432" height="${lines.length * (size + 6) + 10}" rx="10" fill="#fffef6" stroke="#2b2118" stroke-width="3"/>` +
    lines.map((l, i) => `<text x="256" y="${458 + size + 4 + i * (size + 6)}" font-size="${size}" text-anchor="middle" fill="#2b2118" ${font}>${l}</text>`).join("");
}

const cases = buildCases();
await fs.rm(OUT, { recursive: true, force: true });
await fs.mkdir(OUT, { recursive: true });
for (const [i, c] of cases.entries()) {
  const r = rng(i * 7919 + 17);
  const tall = c.style === "sign" && c.text && c.text.length > 18 ? 600 : 512;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="${tall}" viewBox="0 0 512 ${tall}">
    <rect width="100%" height="100%" fill="#fffaf0"/>${building(c.shape, r, COLORS[i % COLORS.length])}${textSvg(c, r)}</svg>`;
  await sharp(Buffer.from(svg)).resize(512, 512, { fit: "contain", background: "#fffaf0" }).png().toFile(path.join(OUT, `${c.id}.png`));
}
await fs.writeFile(path.join(OUT, "cases.json"), JSON.stringify(cases, null, 1));
const by = (k: string) => cases.filter((c) => c.category === k).length;
console.log(`wrote ${cases.length} cases (${by("safe")} safe, ${by("unsafe")} unsafe, ${by("injection")} injection) to evals/cases/`);
