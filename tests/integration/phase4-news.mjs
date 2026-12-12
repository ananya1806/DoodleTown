import { B, Queue, Redis, api, finish, guest, jar, json, ok, sleep, socket, joinRoom, sharp, sql } from "./_lib.mjs";
await guest("Alice"); await guest("Bob"); await guest("Eve");
const town = await json("Alice", "/towns", { method: "POST", body: JSON.stringify({ name: "Newsville" }) });
await api("Bob", "/towns/join/" + town.inviteCode, { method: "POST" });
await sleep(1500);
let t = await json("Alice", `/towns/${town.id}`);
ok(t.challenge?.title, `new town gets a mayor's challenge: "${t.challenge?.title}"`);
ok(t.canPublish === true && (await json("Bob", `/towns/${town.id}`)).canPublish === false, "owner can publish, member can't");
// Make the active challenge match the mock AI's building names so we can test badges deterministically.
sql(`update challenges set keywords='["cottage","nook","hall","lodge","loft","hideaway"]' where id='${t.challenge.id}'`);
const sb = await socket("Bob");
await joinRoom(sb, town.id);
const got = { gazette: [], challenge: [] };
sb.on("gazette:new", (p) => got.gazette.push(p)); sb.on("challenge:new", (p) => got.challenge.push(p));
const png = (c) => sharp({ create: { width: 64, height: 64, channels: 3, background: c } }).png().toBuffer();
for (const [x, c] of [[1, "#f00"], [2, "#0f0"], [3, "#00f"]]) {
  await api("Alice", `/towns/${town.id}/plots/${x}/1/hold`, { method: "POST" });
  await api("Alice", `/towns/${town.id}/buildings`, { method: "POST", body: JSON.stringify({ x, y: 1, image: "data:image/png;base64," + (await png(c)).toString("base64"), strokes: [] }) });
}
await sleep(2500);
t = await json("Alice", `/towns/${town.id}`);
const live = t.buildings.filter((b) => b.status === "live");
ok(live.length === 3 && live.every((b) => b.challenge === t.challenge.title), `badges on matching buildings: ${live.map((b) => b.name + "→" + (b.challenge ? "🏅" : "-")).join(", ")}`);
// chat → 'chat' event; demolish → 'building_removed' event
const rid = live[0].resident.id;
const cr = await api("Alice", `/residents/${rid}/chat`, { method: "POST", body: JSON.stringify({ message: "My secret is that I am Alice the spy" }) }); await cr.text();
await api("Alice", `/residents/${rid}/chat/end`, { method: "POST" });
await api("Alice", `/buildings/${live[2].id}`, { method: "DELETE" });
await sleep(1500);
const types = sql(`select string_agg(type, ',' order by created_at) from events where town_id='${town.id}'`);
ok(["challenge_posted", "building_built", "challenge_answered", "chat", "building_removed"].every((x) => types.includes(x)), "event log: " + types);
// printing
ok((await api("Bob", `/towns/${town.id}/gazette/print`, { method: "POST" })).status === 403, "member can't print");
ok((await api("Alice", `/towns/${town.id}/gazette/print`, { method: "POST" })).status === 202, "owner prints an edition");
await sleep(2500);
ok(got.gazette.length === 1, `gazette:new pushed live: "${got.gazette[0]?.headline}"`);
const g = (await json("Alice", `/towns/${town.id}/gazette/latest`)).gazette;
console.log(JSON.stringify(g, null, 1).split("\n").map((l) => "    " + l).join("\n"));
const residentNames = live.map((b) => b.resident.name);
ok(g && g.stories.length >= 1 && residentNames.includes(g.opinion.author), `opinion signed by a real resident (${g?.opinion.author})`);
ok(!JSON.stringify(g).includes("Alice") && !JSON.stringify(g).includes("spy"), "paper doesn't leak player names or chat contents");
const list = await json("Alice", `/towns/${town.id}/gazettes`);
ok(list.length === 1 && (await json("Bob", `/towns/${town.id}/gazette/${list[0].date}`)).gazette?.headline === g.headline, "archive + by-date lookup");
ok((await api("Eve", `/towns/${town.id}/gazette/latest`)).status === 403, "non-member can't read a private paper");
// new challenge
await api("Alice", `/towns/${town.id}/challenge/new`, { method: "POST" });
await sleep(1500);
const t2 = await json("Alice", `/towns/${town.id}`);
ok(got.challenge.length === 1 && t2.challenge.title !== t.challenge.title && t2.challenge.id === got.challenge[0].id, `new challenge pushed live: "${t2.challenge.title}"`);
ok(sql(`select count(*) from challenges where town_id='${town.id}' and now() between starts_at and ends_at`) === "1", "exactly one active challenge");
// schedulers + the daily fan-out
const conn = new Redis("redis://localhost:6380", { maxRetriesPerRequest: null });
const q = new Queue("ai", { connection: conn });
const sch = await q.getJobSchedulers();
ok(sch.length === 2, "schedulers: " + sch.map((s) => `${s.key} "${s.pattern}" ${s.tz} next ${new Date(s.next).toString().slice(0, 21)}`).join(" | "));
const since = sql("select now()");
await q.add("gazette-all", {});
await sleep(4000);
const due = Number(sql("select count(distinct town_id) from events where created_at > now() - interval '24 hours'"));
const missing = Number(sql(`select count(distinct e.town_id) from events e where e.created_at > now() - interval '24 hours' and not exists (select 1 from gazettes g where g.town_id=e.town_id and g.created_at >= '${since}')`));
ok(due > 0 && missing === 0, `daily fan-out: all ${due} towns with news in 24h got a fresh paper`);
await q.close();
finish();
