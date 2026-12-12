// Unit tests for the deterministic creature wander path. Run: npm run test:unit
import { creaturePosition } from "../../packages/shared/src/creatures";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { c ? pass++ : fail++; console.log(c ? "PASS" : "FAIL", m); };
const id = "8a1f6d1e-1111-4222-8333-944455556666";
const t0 = 1_796_600_000_000;

const a = creaturePosition(id, 10, 10, t0, 64, 64), b = creaturePosition(id, 10, 10, t0, 64, 64);
ok(a.x === b.x && a.y === b.y, "same id + time → same position on every client");
const other = creaturePosition("another-id", 10, 10, t0, 64, 64);
ok(other.x !== a.x || other.y !== a.y, "different creatures take different paths");

let maxFromHome = 0, maxStep = 0, outside = 0, moved = 0;
let prev = creaturePosition(id, 10, 10, t0, 64, 64);
for (let t = t0; t < t0 + 3_600_000; t += 100) { // an hour, every 100ms
  const p = creaturePosition(id, 10, 10, t, 64, 64);
  maxFromHome = Math.max(maxFromHome, Math.hypot(p.x - 10, p.y - 10));
  maxStep = Math.max(maxStep, Math.hypot(p.x - prev.x, p.y - prev.y));
  if (p.x < 0 || p.y < 0 || p.x > 64 || p.y > 64) outside++;
  if (p.x !== prev.x || p.y !== prev.y) moved++;
  prev = p;
}
ok(maxFromHome <= 3 + 1e-9, `stays within 3 plots of home (max ${maxFromHome.toFixed(2)})`);
ok(maxStep < 0.14, `strolls, never teleports: peak ${(maxStep * 10).toFixed(2)} plots/s (limit 1.4)`);
ok(moved > 10_000 && moved < 36_000, `walks most of the time and pauses at waypoints (${Math.round(moved / 360)}% moving)`);
ok(outside === 0, "never leaves the town");

// Near the edge of a small private town: clamped inside the map.
let edgeOut = 0;
for (let t = t0; t < t0 + 600_000; t += 250) { const p = creaturePosition(id, 1, 1, t, 16, 16); if (p.x < 0.5 || p.y < 0.5 || p.x > 15.5 || p.y > 15.5) edgeOut++; }
ok(edgeOut === 0, "home in a corner of a 16×16 town: stays on the map");
const facing = new Set<number>();
for (let t = t0; t < t0 + 120_000; t += 500) facing.add(creaturePosition(id, 10, 10, t, 64, 64).facing);
ok(facing.has(1) && facing.has(-1), "turns to face where it's walking");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
