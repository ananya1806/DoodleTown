// Phase 7: Exquisite Corpse creatures. Run with the stack on AI_PROVIDER=mock (uses `node --import tsx` for the shared path fn).
import { api, finish, guest, json, ok, POST, sharp, sleep, sql } from "./_lib.mjs";
import { creaturePosition } from "../../packages/shared/src/creatures.ts";

const W = 512, H = 256;
// A part with a thick vertical line in `color` running to the bottom edge (so the strip has something in it).
const part = async (color, x = 256) => "data:image/png;base64," + (await sharp(Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><path d="M${x},20 L${x},${H}" stroke="${color}" stroke-width="24"/><circle cx="${x}" cy="60" r="40" fill="${color}"/></svg>`)).png().toBuffer()).toString("base64");
const raw = async (dataUrl) => sharp(Buffer.from(dataUrl.split(",")[1], "base64")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

const users = ["Ana", "Bo", "Cy", "Dee", "Eve"];
for (const u of users) await guest(u);
const town = await json("Ana", "/towns", POST({ name: "Critter Town" }));
for (const u of ["Bo", "Cy", "Dee"]) await api(u, "/towns/join/" + town.inviteCode, { method: "POST" });
// A building, so residents can notice the creature
await api("Ana", `/towns/${town.id}/plots/5/5/hold`, { method: "POST" });
const house = (await (await api("Ana", `/towns/${town.id}/buildings`, POST({ x: 5, y: 5, image: await part("#888"), strokes: [] }))).json()).id;

console.log("— party creature: turn order, one part each");
let room = await json("Ana", `/towns/${town.id}/creature-rooms`, POST({ mode: "party" }));
room = await json("Ana", `/creature-rooms/${room.id}/claim`, POST());
ok(room.myTurn === "head" && room.guide === null, "creator draws the head first, with no guide");
ok((await api("Bo", `/creature-rooms/${room.id}/claim`, POST())).status === 409, "only one artist at a time (409 while the head is being drawn)");
const head = await part("#d33", 200);
await api("Ana", `/creature-rooms/${room.id}/parts`, POST({ image: head }));
ok((await api("Ana", `/creature-rooms/${room.id}/claim`, POST())).status === 403, "party mode: the head artist can't also draw the body");
room = await json("Bo", `/creature-rooms/${room.id}/claim`, POST());
ok(room.myTurn === "body", "next player gets the body");

console.log("— secrecy: you only see a strip of the part above");
const strip = await raw(room.guide);
const headRaw = await sharp(Buffer.from(head.split(",")[1], "base64")).ensureAlpha().extract({ left: 0, top: H - 40, width: W, height: 40 }).raw().toBuffer();
ok(strip.info.width === 512 && strip.info.height === 40 && Buffer.compare(strip.data, headRaw) === 0, "body artist's guide = exactly the bottom 40px of the head");
const cyView = await json("Cy", `/creature-rooms/${room.id}`);
ok(cyView.guide === null && cyView.myTurn === null, "someone who isn't drawing gets no guide at all");
ok(!JSON.stringify(await json("Bo", `/creature-rooms/${room.id}`)).includes(head.slice(30, 200)), "the full head image is never sent to anyone");
ok((await api("Bo", `/files/creatures/parts/${room.id}-0.png`)).status === 404, "individual parts are never served as files");
await api("Bo", `/creature-rooms/${room.id}/parts`, POST({ image: await part("#3a3", 300) }));
room = await json("Cy", `/creature-rooms/${room.id}/claim`, POST());
const strip2 = await raw(room.guide);
ok(room.myTurn === "legs" && strip2.info.height === 40, "legs artist gets the body's strip");
ok((await api("Dee", `/creature-rooms/${room.id}/claim`, POST())).status === 409, "a fourth player can't jump in");
room = await json("Cy", `/creature-rooms/${room.id}/parts`, POST({ image: await part("#33d", 256) }));
ok(room.status === "complete" && room.creatureId, "legs done → creature stitched");

console.log("— the reveal");
let c;
for (let i = 0; i < 20; i++) { await sleep(500); c = (await json("Dee", `/towns/${town.id}`)).creatures.find((x) => x.id === room.creatureId); if (c?.status === "live") break; }
ok(c?.status === "live" && c.entry?.name && c.entry.species && c.entry.entry && c.homeX !== null, `creature catalogued: "${c?.entry?.name}" (${c?.entry?.species})`);
ok(JSON.stringify(c.makers) === JSON.stringify(["Ana", "Bo", "Cy"]), "credited to its three artists in order");
const img = await api("Dee", `/files/creatures/${room.creatureId}.png`);
const meta = await sharp(Buffer.from(await img.arrayBuffer())).metadata();
ok(img.status === 200 && meta.width === 512 && meta.height === 768 && meta.hasAlpha, "stitched image: 512×768, transparent");
const px = async (y) => { const { data } = await sharp(Buffer.from(await (await api("Dee", `/files/creatures/${room.creatureId}.png`)).arrayBuffer())).extract({ left: y.x, top: y.y, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true }); return [...data]; };
const [hp, bp, lp] = [await px({ x: 200, y: 60 }), await px({ x: 300, y: 256 + 60 }), await px({ x: 256, y: 512 + 60 })];
ok(hp[0] > 180 && hp[1] < 80 && bp[1] > 120 && bp[0] < 100 && lp[2] > 180 && lp[0] < 100, "head (red) on top, body (green) in the middle, legs (blue) at the bottom");
ok((await api("Eve", `/creature-rooms/${room.id}`)).status === 403 && (await api("Eve", `/files/creatures/${room.creatureId}.png`)).status === 403, "outsiders can't see the room or the creature");

console.log("— solo creature");
let solo = await json("Dee", `/towns/${town.id}/creature-rooms`, POST({ mode: "solo" }));
ok((await api("Bo", `/creature-rooms/${solo.id}/claim`, POST())).status === 403, "someone else can't take a part of your solo creature");
for (const col of ["#d33", "#3a3", "#33d"]) { await api("Dee", `/creature-rooms/${solo.id}/claim`, POST()); solo = await json("Dee", `/creature-rooms/${solo.id}/parts`, POST({ image: await part(col) })); }
ok(solo.status === "complete" && solo.creatureId, "one artist can draw all three parts in solo mode");

console.log("— the town reacts");
await sleep(1500);
ok(sql(`select count(*) from events where town_id='${town.id}' and type='creature_born'`) === "2", "both creatures logged as town news");
await api("Ana", `/towns/${town.id}/gazette/print`, { method: "POST" });
let g = null;
for (let i = 0; i < 20 && !g; i++) { await sleep(500); g = (await json("Ana", `/towns/${town.id}/gazette/latest`)).gazette; }
ok(g && JSON.stringify(g).includes(c.entry.name), `the Gazette reports it: "${g?.headline}"`);
// A resident mentions it when it's wandering right outside (positions come from the same shared path the map draws).
const b = (await json("Ana", `/buildings/${house}`));
const near = () => { const p = creaturePosition(c.id, c.homeX, c.homeY, Date.now(), 16, 16); return Math.hypot(p.x - 5.5, p.y - 5.5); };
sql(`update creatures set home_x=5.5, home_y=5.5 where id='${c.id}'`); c.homeX = 5.5; c.homeY = 5.5; // live right next door
for (let i = 0; i < 40 && near() > 2; i++) await sleep(250);
const say = async () => (await api("Ana", `/residents/${b.resident.id}/chat`, POST({ message: "What's new around here?" }))).text();
const reply = await say();
ok(near() <= 2.5 && reply.includes(c.entry.name), `resident notices the creature outside (${near().toFixed(1)} plots away): "${reply.slice(0, 90)}…"`);
finish();
