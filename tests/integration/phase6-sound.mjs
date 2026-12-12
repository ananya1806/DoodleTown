// Phase 6: every building gets a deterministic loop from its strokes, computed by the server at placement.
import { POST, api, finish, guest, json, ok, png, sleep } from "./_lib.mjs";

const line = (x0, y0, x1, y1, n = 40) => Array.from({ length: n }, (_, i) => [x0 + ((x1 - x0) * i) / (n - 1), y0 + ((y1 - y0) * i) / (n - 1), 0.5]);
const zig = (y0, teeth, amp) => Array.from({ length: teeth * 2 }, (_, i) => line(100 + (300 * i) / (teeth * 2), y0 + (i % 2 ? amp : 0), 100 + (300 * (i + 1)) / (teeth * 2), y0 + ((i + 1) % 2 ? amp : 0), 6)).flat();
const smoothHouse = [line(140, 440, 140, 260), line(140, 260, 372, 260), line(372, 260, 372, 440), line(140, 440, 372, 440)].map((points) => ({ color: "#3b82c4", size: 14, points }));
// Zigzag walls all the way up (a mostly-smooth drawing with a small spiky part reads as smooth overall, by design).
const zagWall = (x, amp) => Array.from({ length: 16 }, (_, i) => line(x + (i % 2 ? amp : 0), 40 + i * 27.5, x + ((i + 1) % 2 ? amp : 0), 40 + (i + 1) * 27.5, 6)).flat();
const spikyTower = [zagWall(220, 25), zagWall(270, 25), zig(40, 4, 25)].map((points) => ({ color: "#2b2118", size: 14, points }));

await guest("Composer");
const town = await json("Composer", "/towns", POST({ name: "Music Town" }));
const place = async (x, strokes) => {
  await api("Composer", `/towns/${town.id}/plots/${x}/0/hold`, { method: "POST" });
  return (await api("Composer", `/towns/${town.id}/buildings`, POST({ x, y: 0, image: await png("#fff"), strokes }))).json();
};
const a = await place(0, smoothHouse), b = await place(1, spikyTower), c = await place(2, []);
ok(a.sound && b.sound && c.sound, "every new building comes back with a sound");
ok(a.sound.mode === "major" && a.sound.instrument === "bell", `smooth blue house → major bell (${a.sound.mode} ${a.sound.instrument}, jaggedness ${a.sound.features.jaggedness})`);
ok(b.sound.mode === "minor" && b.sound.octave === 5 && b.sound.instrument === "buzz", `spiky tall dark tower → minor, high, buzz (${b.sound.mode}, octave ${b.sound.octave}, ${b.sound.instrument}, jaggedness ${b.sound.features.jaggedness})`);
ok(c.sound.pattern.length === 8 && c.sound.pattern.some(Boolean), "a building with no strokes still gets a playable loop");
const again = (await json("Composer", `/towns/${town.id}`)).buildings.find((x) => x.id === a.id);
ok(JSON.stringify(again.sound) === JSON.stringify(a.sound), "the loop is stored, so everyone hears the same tune");
finish();
