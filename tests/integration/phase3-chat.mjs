import { B, WEB, api, build, finish, guest, json, ok, POST, redisCli, sleep, sql } from "./_lib.mjs";

await guest("Alice"); const bobId = await guest("Bob"); await guest("Eve");
const town = await json("Alice", "/towns", POST({ name: "Chatville" }));
await api("Bob", "/towns/join/" + town.inviteCode, { method: "POST" });
await build("Alice", town.id, 2, 2, "#f00"); await build("Alice", town.id, 3, 2, "#0f0"); await build("Alice", town.id, 9, 9, "#00f");
await sleep(2500);
const { buildings } = await json("Alice", `/towns/${town.id}`);
const A = buildings.find((b) => b.x === 2), N = buildings.find((b) => b.x === 3), FAR = buildings.find((b) => b.x === 9);
ok(A.resident && N.resident && FAR.resident, "all three buildings have residents");
const rid = A.resident.id;
async function say(who, message, base = B) {
  const t0 = Date.now();
  const r = await api(who, `/residents/${rid}/chat`, POST({ message }), base);
  if (!r.ok) return { status: r.status, text: (await r.json()).error };
  const reader = r.body.getReader(), dec = new TextDecoder();
  let text = "", first = null, chunks = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; first ??= Date.now() - t0; chunks++; text += dec.decode(value); }
  return { status: r.status, text, first, total: Date.now() - t0, chunks, cache: r.headers.get("x-cache") };
}
let r = await say("Alice", "My name is Alice and I love blueberry pancakes");
ok(r.text.includes(N.resident.name), "gossips about the neighbor next door");
ok(!r.text.includes(FAR.resident.name), "doesn't mention the resident 7 plots away");
await api("Alice", `/residents/${rid}/chat/end`, { method: "POST" });
await sleep(2000);
ok(sql(`select count(*) from memories where resident_id='${rid}'`) !== "0", "chat summarized into a memory");
r = await say("Alice", "Do you remember what food I like?");
ok(/pancake/i.test(r.text), "recalls the memory in a later chat");
r = await say("Alice", "Tell me more about your neighbors", WEB + "/api");
ok(r.status === 200 && r.chunks > 3 && r.first < r.total - 100, `streams through the Next proxy (${r.chunks} chunks)`);
const g1 = await say("Bob", "Hello!"), g2 = await say("Bob", "hello");
ok(g1.cache === null && g2.cache === "hit" && g1.text === g2.text, `first-visit greeting served from cache (1st: ${g1.status} ${g1.cache ?? "miss"}, 2nd: ${g2.status} ${g2.cache ?? "miss"} ${g2.status === 200 ? "" : g2.text})`);
const day = new Date().toISOString().slice(0, 10);
redisCli(`set chatcap:${bobId}:${day} 30`);
ok((await say("Bob", "Are you still awake?")).status === 429, "daily message cap → 429");
ok((await api("Eve", `/residents/${rid}/chat`, POST({ message: "hi" }))).status === 403, "non-member can't chat");
finish();
