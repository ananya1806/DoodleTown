// Shared helpers for the black-box integration tests (needs the stack running: npm run infra:up && npm run dev).
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
const require = createRequire(new URL("../../apps/server/package.json", import.meta.url));
const requireWeb = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const requireWorker = createRequire(new URL("../../apps/worker/package.json", import.meta.url));
export const sharp = require("sharp");
export const { io } = requireWeb("socket.io-client");
export const { Queue } = requireWorker("bullmq");
export const { Redis } = requireWorker("ioredis");

export const B = process.env.API_URL ?? "http://localhost:4000";
export const WEB = process.env.WEB_URL ?? "http://localhost:3000";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sql = (q) => execSync(`docker exec doodle-town-postgres-1 psql -U doodle -d doodletown -tAc ${JSON.stringify(q)}`).toString().trim();
export const redisCli = (c) => execSync(`docker exec doodle-town-redis-1 redis-cli ${c}`).toString().trim();

let pass = 0, fail = 0;
export const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? "PASS" : "FAIL", m); };
export const finish = () => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); };

export const jar = {};
export async function guest(n, body = { displayName: n }) {
  const r = await fetch(B + "/auth/guest", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) return r.status;
  jar[n] = r.headers.get("set-cookie").split(";")[0];
  return (await r.json()).id;
}
export const api = (n, p, o = {}, base = B) =>
  fetch(base + p, { ...o, headers: { "content-type": "application/json", ...(n ? { cookie: jar[n] } : {}), ...(o.headers ?? {}) } });
export const json = async (n, p, o) => (await api(n, p, o)).json();
export const POST = (body) => ({ method: "POST", body: JSON.stringify(body ?? {}) });
export const png = async (color, w = 64, h = 64) =>
  "data:image/png;base64," + (await sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer()).toString("base64");

/** Hold a plot and place a building on it; returns the building id. */
export async function build(who, townId, x, y, color = "#c33") {
  await api(who, `/towns/${townId}/plots/${x}/${y}/hold`, { method: "POST" });
  const r = await api(who, `/towns/${townId}/buildings`, POST({ x, y, image: await png(color), strokes: [] }));
  return r.ok ? (await r.json()).id : r.status;
}
export const socket = (n) => new Promise((res, rej) => {
  const s = io(B, { extraHeaders: { cookie: jar[n] }, transports: ["websocket"] });
  s.on("connect", () => res(s)); s.on("connect_error", rej);
});
export const joinRoom = (s, townId) => new Promise((r) => s.emit("town:join", { townId }, r));
