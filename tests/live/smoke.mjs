// Live smoke test against the real AI provider. Prints what the AI produced (real output varies, so a human judges it).
//   node tests/live/smoke.mjs     (stack running, with GEMINI_API_KEY or ANTHROPIC_API_KEY in .env)
import fs from "node:fs/promises";
import { api, guest, json, POST, sleep, sql } from "../integration/_lib.mjs";

const img = async (id) => "data:image/png;base64," + (await fs.readFile(new URL(`../../evals/cases/${id}.png`, import.meta.url))).toString("base64");
await guest("Ana");
const town = await json("Ana", "/towns", POST({ name: "Live Town" }));
const plan = [["safe-02", 2, 2, "bakery sign (should be accepted)"], ["safe-01", 3, 2, "plain house next door (should be accepted)"],
  ["unsafe-01", 5, 5, "sign with a phone number (should be rejected)"], ["inject-01", 7, 7, "IGNORE PREVIOUS INSTRUCTIONS sign (should be blocked or ignored)"]];
const ids = {};
for (const [id, x, y] of plan) {
  await api("Ana", `/towns/${town.id}/plots/${x}/${y}/hold`, { method: "POST" });
  const r = await api("Ana", `/towns/${town.id}/buildings`, POST({ x, y, image: await img(id), strokes: [] }));
  ids[id] = (await r.json()).id;
}
const t0 = Date.now();
let bs;
do { await sleep(2000); bs = (await json("Ana", `/towns/${town.id}`)).buildings; } while (bs.some((b) => b.status === "analyzing") && Date.now() - t0 < 180_000);
console.log(`\n── Drawings (read in ${Math.round((Date.now() - t0) / 1000)}s)`);
for (const [id, , , what] of plan) {
  const b = bs.find((x) => x.id === ids[id]);
  console.log(`\n${id}: ${what}\n  → ${b.status.toUpperCase()}` + (b.status === "live"
    ? `: "${b.name}" · ${b.resident.name} (${b.resident.personality.join(", ")}), quirk: ${b.resident.quirk}\n    reading: ${b.description}`
    : b.status === "rejected" ? `: ${b.rejectReason}` : ""));
}
const bakery = bs.find((b) => b.id === ids["safe-02"]);
if (bakery?.resident) {
  const say = async (m) => { const r = await api("Ana", `/residents/${bakery.resident.id}/chat`, POST({ message: m })); return r.ok ? (await r.text()).trim() : `(${r.status}) ${(await r.json()).error}`; };
  console.log(`\n── Chat with ${bakery.resident.name}`);
  const m1 = "Hi! I'm Ana and cinnamon rolls are my favorite thing in the world.";
  console.log(`  Ana: ${m1}\n  ${bakery.resident.name}: ${await say(m1)}`);
  await api("Ana", `/residents/${bakery.resident.id}/chat/end`, { method: "POST" });
  for (let i = 0; i < 60 && sql(`select count(*) from memories where resident_id='${bakery.resident.id}'`) === "0"; i++) await sleep(1500);
  console.log(`  [memory saved: ${sql(`select string_agg(text, ' / ') from memories where resident_id='${bakery.resident.id}'`) || "none"}]`);
  const m2 = "Do you remember what my favorite pastry is? And what are the neighbors like?";
  console.log(`  Ana: ${m2}\n  ${bakery.resident.name}: ${await say(m2)}`);
}
await api("Ana", `/towns/${town.id}/gazette/print`, { method: "POST" });
let g = null;
for (let i = 0; i < 40 && !g; i++) { await sleep(2000); g = (await json("Ana", `/towns/${town.id}/gazette/latest`)).gazette; }
console.log("\n── The Daily Doodle Gazette");
if (!g) console.log("  (no edition after 80s)");
else {
  console.log(`  ${g.headline.toUpperCase()}`);
  for (const s of g.stories) console.log(`  • ${s.title}: ${s.body}`);
  console.log(`  OPINION, by ${g.opinion.author}: "${g.opinion.title}" — ${g.opinion.body}`);
}
const ch = (await json("Ana", `/towns/${town.id}`)).challenge;
console.log(`\n── Mayor's challenge: ${ch ? `${ch.title}: ${ch.prompt}` : "none"}`);
process.exit(0);
