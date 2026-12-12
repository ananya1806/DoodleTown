// Turns a drawing's strokes into a short, deterministic music loop. Pure function: the server computes it once
// when a building is placed (stored in buildings.sound), and the browser only plays it.
//
// Everything is in the key of C so neighboring buildings always sound good together:
//   smooth lines → C major pentatonic (C D E G A), slower notes
//   jagged lines → A natural minor (A B C D E F G: same notes as C major, darker center), faster notes
//   tall drawing → higher octave · wide → lower · many strokes → busier pattern · ink color → instrument

export type Instrument = "marimba" | "pluck" | "bell" | "organ" | "pad" | "buzz";
type Stroke = { color: string; size: number; points: [number, number, number][] };

export type SoundFeatures = {
  strokes: number;
  jaggedness: number;   // sharp back-and-forth bending, radians per 10 px of line
  aspect: number;       // drawing height / width
  dominantColor: string;
};
export const SOUND_VERSION = 2; // bump when the mapping changes; the server recomputes older loops at startup
export type BuildingSound = {
  v: number;
  mode: "major" | "minor";
  subdivision: "4n" | "8n" | "16n";
  octave: 3 | 4 | 5;
  instrument: Instrument;
  pattern: (string | null)[]; // 8 steps of note names ("E4") or rests
  features: SoundFeatures;
};

const MAJOR_PENTA = ["C", "D", "E", "G", "A"];
const NATURAL_MINOR = ["A", "B", "C", "D", "E", "F", "G"];
// Calibrated in tests/unit/sound.test.ts: smooth shapes (±3px hand wobble, circles, round windows, spirals, a house drawn
// in one stroke) score ≤ 0.18; zigzags, spiky roofs and hand-drawn zigzags with rounded tips score ≥ 0.34.
export const JAGGED_THRESHOLD = 0.25;
const RESAMPLE_PX = 10;
const STRAIGHT = 0.12;     // turns under ~7° between 10px steps count as "going straight"
const SHARP_BEND = 0.7;    // a bend over ~40° is sharp

function rng(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  return () => { h = (Math.imul(h ^ (h >>> 15), 2246822507) + 0x6d2b79f5) >>> 0; return h / 2 ** 32; };
}

function hexToHsl(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  const full = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(hue * 60 + 360) % 360, s, l];
}

/** Ink color → instrument family. */
export function instrumentFor(color: string): Instrument {
  const [h, s, l] = hexToHsl(color);
  if (l > 0.9) return "pad";                        // white / very light
  if (s < 0.25 || l < 0.25) return "marimba";       // black, grey, dark brown ink
  if (h < 45 || h >= 320) return "pluck";           // red, orange, pink
  if (h < 70) return "bell";                        // yellow
  if (h < 170) return "organ";                      // green
  if (h < 260) return "bell";                       // blue
  return "pad";                                     // purple
}

/**
 * Jaggedness = sharp back-and-forth bends per 10 px of line.
 * Consecutive turns in the same direction are merged into one "bend", so a corner counts the same wherever the samples
 * fall. A bend counts only if it's sharp AND next to a sharp bend the other way: zigzags and spikes alternate
 * left/right, while circles, spirals and the corners of a box turn steadily one way and stay "smooth".
 */
export function strokeFeatures(strokes: Stroke[]): SoundFeatures | null {
  let jag = 0, length = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const inkByColor = new Map<string, number>();
  for (const s of strokes) {
    const pts: [number, number][] = [];
    for (const [x, y] of s.points) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      const last = pts.at(-1);
      if (!last || Math.hypot(x - last[0], y - last[1]) >= RESAMPLE_PX) pts.push([x, y]);
    }
    let len = 0;
    const bends: number[] = []; // signed total turn of each bend
    let cur = 0;
    for (let i = 1; i < pts.length; i++) {
      len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (i < 2) continue;
      const a1 = Math.atan2(pts[i - 1][1] - pts[i - 2][1], pts[i - 1][0] - pts[i - 2][0]);
      const a2 = Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0]);
      let d = a2 - a1;
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      if (Math.abs(d) < STRAIGHT) { if (cur) bends.push(cur); cur = 0; }          // straight bit ends the bend
      else if (cur && Math.sign(d) !== Math.sign(cur)) { bends.push(cur); cur = d; } // turned the other way: new bend
      else cur += d;
    }
    if (cur) bends.push(cur);
    const sharp = (b: number | undefined) => b !== undefined && Math.abs(b) > SHARP_BEND;
    bends.forEach((b, i) => {
      const reversal = (sharp(bends[i - 1]) && Math.sign(bends[i - 1]!) !== Math.sign(b)) || (sharp(bends[i + 1]) && Math.sign(bends[i + 1]!) !== Math.sign(b));
      if (sharp(b) && reversal) jag += Math.abs(b);
    });
    length += len;
    inkByColor.set(s.color, (inkByColor.get(s.color) ?? 0) + len * s.size);
  }
  if (!strokes.length || !isFinite(minX)) return null;
  const dominantColor = [...inkByColor.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "#2b2118";
  return {
    strokes: strokes.length,
    jaggedness: length > 0 ? (jag / length) * 10 : 0,
    aspect: (maxY - minY + 1) / (maxX - minX + 1),
    dominantColor,
  };
}

/** Strokes (may be empty, e.g. for API-created buildings) + a stable seed → the building's loop. */
export function designSound(strokes: Stroke[], seed: string): BuildingSound {
  const r = rng(seed);
  const f = strokeFeatures(strokes) ?? { strokes: 0, jaggedness: r() * 0.3, aspect: 1, dominantColor: "#2b2118" };
  const jagged = f.jaggedness > JAGGED_THRESHOLD;
  const mode = jagged ? "minor" : "major";
  const scale = jagged ? NATURAL_MINOR : MAJOR_PENTA;
  const octave = f.aspect > 1.4 ? 5 : f.aspect < 0.7 ? 3 : 4;
  const subdivision = jagged ? (f.jaggedness > JAGGED_THRESHOLD * 2 ? "16n" : "8n") : f.strokes > 25 ? "8n" : "4n";
  let instrument = instrumentFor(f.dominantColor);
  if (jagged && instrument === "marimba") instrument = "buzz"; // scratchy dark ink gets a buzzier voice

  // 8-step random walk over the scale, starting and ending near the tonic. Busier drawings → fewer rests.
  const density = Math.min(1, 0.35 + f.strokes / 40);
  let degree = 0;
  const pattern = Array.from({ length: 8 }, (_, i) => {
    if (i > 0 && i < 7 && r() > density) return null;
    if (i > 0) degree = Math.max(-2, Math.min(scale.length + 2, degree + Math.round((r() - 0.5) * 4)));
    if (i === 7) degree = r() < 0.5 ? 0 : scale.length; // resolve to the tonic (or its octave)
    const idx = ((degree % scale.length) + scale.length) % scale.length;
    const oct = octave + Math.floor(degree / scale.length);
    // In A minor, notes A and B sit below the C that starts each octave: keep them in the same register.
    const fixOct = jagged && (scale[idx] === "A" || scale[idx] === "B") ? oct - 1 : oct;
    return `${scale[idx]}${Math.max(2, Math.min(6, fixOct))}`;
  });
  return { v: SOUND_VERSION, mode, subdivision, octave, instrument, pattern, features: { ...f, jaggedness: +f.jaggedness.toFixed(3), aspect: +f.aspect.toFixed(3) } };
}
