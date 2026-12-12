// Unit tests for the strokes → music mapping. Run: npm run test:unit
import { designSound, instrumentFor, JAGGED_THRESHOLD, strokeFeatures } from "../../packages/shared/src/sound";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { c ? pass++ : fail++; console.log(c ? "PASS" : "FAIL", m); };
type P = [number, number, number];
const line = (x0: number, y0: number, x1: number, y1: number, n = 60): P[] =>
  Array.from({ length: n }, (_, i) => [x0 + ((x1 - x0) * i) / (n - 1), y0 + ((y1 - y0) * i) / (n - 1), 0.5]);
const circle = (cx: number, cy: number, r: number, n = 120): P[] =>
  Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n), 0.5]);
const zigzag = (x0: number, y0: number, w: number, teeth: number, amp: number): P[] =>
  Array.from({ length: teeth * 2 + 1 }, (_, i) => line(x0 + (w * i) / (teeth * 2), y0 + (i % 2 ? amp : 0), x0 + (w * (i + 1)) / (teeth * 2), y0 + ((i + 1) % 2 ? amp : 0), 6)).flat();
const jitter = (pts: P[], a: number): P[] => pts.map(([x, y, p], i) => [x + Math.sin(i * 7.3) * a, y + Math.cos(i * 3.1) * a, p]);
const ink = (points: P[], color = "#2b2118") => ({ color, size: 14, points });
const round = (pts: P[], k = 3): P[] => pts.map((_, i) => {
  const w = pts.slice(Math.max(0, i - k), i + k + 1);
  return [w.reduce((t, p) => t + p[0], 0) / w.length, w.reduce((t, p) => t + p[1], 0) / w.length, 0.5];
});
const zagWall = (x: number, amp: number): P[] =>
  Array.from({ length: 16 }, (_, i) => line(x + (i % 2 ? amp : 0), 40 + i * 27.5, x + ((i + 1) % 2 ? amp : 0), 40 + (i + 1) * 27.5, 6)).flat();

// A plain house: 4 straight walls + 2 roof lines.
const house = [ink(line(140, 440, 140, 260)), ink(line(140, 260, 372, 260)), ink(line(372, 260, 372, 440)), ink(line(140, 440, 372, 440)), ink(line(120, 270, 256, 150)), ink(line(256, 150, 392, 270))];
const hf = strokeFeatures(house)!;
ok(hf.jaggedness < 0.1, `straight-line house is smooth (${hf.jaggedness.toFixed(3)})`);
ok(designSound(house, "a").mode === "major", "straight-line house → major");

const c = strokeFeatures([ink(circle(256, 256, 100))])!;
ok(c.jaggedness < JAGGED_THRESHOLD, `a circle is smooth, not jagged (${c.jaggedness.toFixed(3)})`);

// Hand wobble (±1.5px, the jitter a real mouse/finger adds) must not flip a house to "jagged".
const wobbly = house.map((s) => ({ ...s, points: jitter(s.points, 1.5) }));
ok(strokeFeatures(wobbly)!.jaggedness < JAGGED_THRESHOLD, `hand-wobbly house still smooth (${strokeFeatures(wobbly)!.jaggedness.toFixed(3)})`);

// Calibration: these straddle JAGGED_THRESHOLD and pin the "feel" of the classifier.
const smoothCases: [string, ReturnType<typeof ink>[]][] = [
  ["house with ±3px wobble", house.map((s) => ({ ...s, points: jitter(s.points, 3) }))],
  ["small round window (r=20)", [ink(circle(256, 256, 20, 40))]],
  ["wobbly circle", [ink(jitter(circle(256, 256, 100), 2))]],
  ["spiral", [ink(Array.from({ length: 300 }, (_, i): P => [256 + i * 0.6 * Math.cos(i / 12), 256 + i * 0.6 * Math.sin(i / 12), 0.5]))]],
  ["house in one stroke, ±3px wobble", [ink(jitter([...line(140, 440, 140, 260), ...line(140, 260, 256, 150), ...line(256, 150, 372, 260), ...line(372, 260, 372, 440), ...line(372, 440, 140, 440)], 3))]],
];
const jaggedCases: [string, ReturnType<typeof ink>[]][] = [
  ["gentle zigzag (6 teeth, 20px)", [ink(zigzag(100, 200, 300, 6, 20))]],
  ["house with a spiky roof", [...house.slice(0, 4), ink(zigzag(100, 150, 300, 10, 40))]],
  ["sawtooth roof", [ink(zigzag(100, 200, 300, 10, 15))]],
  // A real hand-drawn zigzag has rounded tips: a corner split across samples must still count.
  ["hand-drawn zigzag (rounded tips, ±2px)", [ink(jitter(round(zigzag(100, 200, 300, 10, 35)), 2))]],
  ["tower with zigzag walls", [ink(zagWall(220, 25)), ink(zagWall(270, 25))]],
];
for (const [name, st] of smoothCases) { const j = strokeFeatures(st)!.jaggedness; ok(j < JAGGED_THRESHOLD, `smooth: ${name} (${j.toFixed(3)})`); }
for (const [name, st] of jaggedCases) { const j = strokeFeatures(st)!.jaggedness; ok(j > JAGGED_THRESHOLD, `jagged: ${name} (${j.toFixed(3)})`); }

const spiky = [ink(zigzag(100, 200, 300, 12, 40)), ink(zigzag(100, 320, 300, 15, 50))];
const sf = strokeFeatures(spiky)!;
const ss = designSound(spiky, "b");
ok(sf.jaggedness > JAGGED_THRESHOLD, `zigzag roof is jagged (${sf.jaggedness.toFixed(3)})`);
ok(ss.mode === "minor" && ss.subdivision !== "4n", `jagged → minor + faster (${ss.mode}, ${ss.subdivision})`);

const tower = [ink(line(240, 40, 240, 480)), ink(line(280, 40, 280, 480)), ink(line(240, 40, 280, 40))];
const wide = [ink(line(20, 300, 490, 300)), ink(line(20, 380, 490, 380)), ink(line(20, 300, 20, 380))];
ok(designSound(tower, "t").octave === 5 && designSound(wide, "w").octave === 3 && designSound(house, "h").octave === 4,
  "tall → octave 5, wide → octave 3, square-ish → 4");

const mapping: [string, string][] = [["#2b2118", "marimba"], ["#d9622b", "pluck"], ["#d94f7a", "pluck"], ["#e8b923", "bell"],
  ["#4f9d4f", "organ"], ["#3b82c4", "bell"], ["#8e5bb5", "pad"], ["#ffffff", "pad"], ["#8a5a33", "pluck"]];
const wrong = mapping.filter(([col, inst]) => instrumentFor(col) !== inst);
ok(!wrong.length, `palette → instruments ${wrong.length ? JSON.stringify(wrong.map(([c]) => [c, instrumentFor(c)])) : "as designed"}`);
const mostlyBlue = [ink(line(0, 0, 500, 0), "#3b82c4"), ink(line(0, 10, 50, 10), "#d9622b")];
ok(designSound(mostlyBlue, "x").instrument === "bell", "dominant ink (by length × brush size) picks the instrument");
ok(designSound(spiky, "b").instrument === "buzz", "jagged dark ink → buzz");

const a1 = JSON.stringify(designSound(house, "same-id")), a2 = JSON.stringify(designSound(house, "same-id"));
ok(a1 === a2, "deterministic: same strokes + id → same loop");
ok(JSON.stringify(designSound(house, "id-1").pattern) !== JSON.stringify(designSound(house, "id-2").pattern), "different buildings get different melodies");
const empty = designSound([], "no-strokes");
ok(empty.pattern.length === 8 && empty.features.strokes === 0, "no strokes (API-created) → still a valid loop");

// Every note in every loop is in the key of C (C major / A minor share one set of pitches) and in range.
const KEY = new Set(["C", "D", "E", "F", "G", "A", "B"]);
let bad = 0;
for (let i = 0; i < 300; i++) for (const n of designSound(i % 2 ? spiky : house, `seed-${i}`).pattern) {
  if (n && (!KEY.has(n[0]) || !/^[A-G][2-6]$/.test(n))) bad++;
}
ok(bad === 0, `600 loops: every note is in the key of C and octaves 2–6 (${bad} bad)`);
ok(designSound(house, "z").pattern.filter(Boolean).length >= 2, "loops are never silent");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
