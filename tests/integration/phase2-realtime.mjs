import { B, api, build, finish, guest, joinRoom, json, ok, POST, sleep, socket } from "./_lib.mjs";

await guest("Alice"); await guest("Bob"); await guest("Eve");
const town = await json("Alice", "/towns", POST({ name: "Realtime" }));
await api("Bob", "/towns/join/" + town.inviteCode, { method: "POST" });
const sa = await socket("Alice"), sb = await socket("Bob"), se = await socket("Eve");
ok((await joinRoom(sa, town.id)).ok && (await joinRoom(sb, town.id)).ok, "members join the town room");
ok(!(await joinRoom(se, town.id)).ok, "non-member refused");
const got = { held: [], live: [], cursor: [], eve: [] };
sb.on("plot:held", (p) => got.held.push(p)); sb.on("building:live", (p) => got.live.push(p)); sb.on("cursor:update", (p) => got.cursor.push(p));
for (const e of ["plot:held", "building:live", "cursor:update"]) se.on(e, () => got.eve.push(e));
for (let i = 0; i < 30; i++) sa.emit("cursor:move", { x: i, y: i });
await sleep(300);
ok(got.cursor.length >= 1 && got.cursor.length <= 3, `cursor updates throttled (${got.cursor.length}/30 delivered)`);
const [r1, r2] = await Promise.all([
  api("Alice", `/towns/${town.id}/plots/2/2/hold`, { method: "POST" }),
  api("Bob", `/towns/${town.id}/plots/2/2/hold`, { method: "POST" }),
]);
ok([r1.status, r2.status].sort().join() === "200,409", `simultaneous holds on one plot → ${r1.status},${r2.status}`);
await sleep(200);
ok(got.held.length >= 1, "plot:held broadcast to the room");
await api(r1.status === 200 ? "Alice" : "Bob", `/towns/${town.id}/plots/2/2/release`, { method: "POST" });
const id = await build("Alice", town.id, 3, 3);
ok(typeof id === "string", "building placed");
await sleep(2500);
ok(got.live.some((p) => p.id === id), "building:live delivered from the worker via Redis");
ok(got.eve.length === 0, "non-member received no events");
// Main Street cooldown
const main = (await json("Eve", "/towns")).find((t) => t.visibility === "public");
// Earlier runs leave buildings on Main Street, so pick two plots that are actually free.
const ms = await json("Eve", `/towns/${main.id}`);
const taken = new Set([...ms.buildings, ...ms.holds].map((b) => `${b.x},${b.y}`));
const free = [];
for (let y = 63; y >= 0 && free.length < 2; y--) for (let x = 63; x >= 0 && free.length < 2; x--) if (!taken.has(`${x},${y}`)) free.push([x, y]);
const placed = await build("Eve", main.id, ...free[0]);
const second = await api("Eve", `/towns/${main.id}/plots/${free[1][0]}/${free[1][1]}/hold`, { method: "POST" });
ok(typeof placed === "string" && second.status === 429, `Main Street cooldown: built, then 2nd hold → ${second.status}`);
[sa, sb, se].forEach((s) => s.close());
finish();
