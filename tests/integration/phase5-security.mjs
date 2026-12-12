// Black-box security checks: authorization matrix, files, reports/moderation, input hardening, headers.
import { B, WEB, POST, api, finish, guest, jar, ok, png, redisCli as redis, sleep, sql } from "./_lib.mjs";
const st = async (n, p, o) => (await api(n, p, o)).status;
const ids = {};
for (const n of ["Alice", "Bob", "Carol", "Dan", "Eve"]) ids[n] = await guest(n);
const town = await (await api("Alice", "/towns", POST({ name: "Secure Town" }))).json();
for (const n of ["Bob", "Carol", "Dan"]) await api(n, "/towns/join/" + town.inviteCode, { method: "POST" });
const mk = async (who, x) => {
  await api(who, `/towns/${town.id}/plots/${x}/0/hold`, { method: "POST" });
  return (await (await api(who, `/towns/${town.id}/buildings`, POST({ x, y: 0, image: await png("#c33"), strokes: [] }))).json()).id;
};
const b1 = await mk("Alice", 0), b2 = await mk("Bob", 1);
await sleep(2500);
const rid = (await (await api("Alice", `/buildings/${b1}`)).json()).resident.id;

console.log("— authorization: outsider (Eve) vs private town");
const T = `/towns/${town.id}`;
const outsider = {
  "GET town": await st("Eve", T), "GET gazette": await st("Eve", `${T}/gazette/latest`), "GET archive": await st("Eve", `${T}/gazettes`),
  "GET review queue": await st("Eve", `${T}/moderation`), "hold plot": await st("Eve", `${T}/plots/5/5/hold`, { method: "POST" }),
  "place building": await st("Eve", `${T}/buildings`, POST({ x: 5, y: 5, image: await png("#000"), strokes: [] })),
  "print gazette": await st("Eve", `${T}/gazette/print`, { method: "POST" }), "new challenge": await st("Eve", `${T}/challenge/new`, { method: "POST" }),
  "GET building": await st("Eve", `/buildings/${b1}`), "GET image": await st("Eve", `/files/buildings/${b1}.png`),
  "chat history": await st("Eve", `/residents/${rid}/chat`), "send chat": await st("Eve", `/residents/${rid}/chat`, POST({ message: "hi" })),
  "report": await st("Eve", `/buildings/${b1}/report`, POST({ reason: "spam" })),
  "moderate": await st("Eve", `/moderation/buildings/${b1}/decision`, POST({ action: "remove" })),
  "delete building": await st("Eve", `/buildings/${b1}`, { method: "DELETE" }),
};
ok(Object.values(outsider).every((s) => s === 403 || s === 404), "outsider blocked on all 15 routes: " + JSON.stringify(outsider));

console.log("— authorization: member (Bob) vs owner-only actions");
const member = {
  "review queue": await st("Bob", `${T}/moderation`), "moderate": await st("Bob", `/moderation/buildings/${b1}/decision`, POST({ action: "restore" })),
  "print": await st("Bob", `${T}/gazette/print`, { method: "POST" }), "challenge": await st("Bob", `${T}/challenge/new`, { method: "POST" }),
  "delete someone else's building": await st("Bob", `/buildings/${b1}`, { method: "DELETE" }),
};
ok(Object.values(member).every((s) => s === 403), "member gets 403 on owner-only actions: " + JSON.stringify(member));
ok(await st(null, `${T}`) === 401 && await st(null, `/files/buildings/${b1}.png`) === 401, "anonymous gets 401 (town, image)");

console.log("— files");
ok(await st("Bob", `/files/buildings/${b1}.png`) === 200, "member can load a live drawing");
const fr = await api("Bob", `/files/buildings/${b1}.png`);
ok(fr.headers.get("content-type") === "image/png" && /sandbox/.test(fr.headers.get("content-security-policy") ?? ""), "image served as image/png with sandbox CSP");
ok(await st("Bob", `/files/buildings/${b1}.strokes.json`) === 404, "strokes JSON is never served");
ok(await st("Bob", `/files/buildings/..%2F..%2F.env`) === 404 && await st("Bob", `/files/..%2F.env`) === 404, "path traversal → 404");

console.log("— reports, auto-hide, review queue");
ok(await st("Alice", `/buildings/${b1}/report`, POST({ reason: "spam" })) === 400, "can't report your own building");
ok(await st("Bob", `/buildings/${b1}/report`, POST({ reason: "lol" })) === 400, "invalid reason rejected");
const r1 = await (await api("Bob", `/buildings/${b1}/report`, POST({ reason: "inappropriate", note: "rude words" }))).json();
ok(await st("Bob", `/buildings/${b1}/report`, POST({ reason: "spam" })) === 409, "duplicate report → 409");
await api("Carol", `/buildings/${b1}/report`, POST({ reason: "spam" }));
const r3 = await (await api("Dan", `/buildings/${b1}/report`, POST({ reason: "personal_info" }))).json();
ok(!r1.hidden && r3.hidden, "hidden after the 3rd distinct report");
const bobView = await (await api("Bob", T)).json();
ok(!bobView.buildings.some((b) => b.id === b1) && await st("Bob", `/files/buildings/${b1}.png`) === 404 && await st("Bob", `/residents/${rid}/chat`) === 404, "hidden: gone from map, image and chat for others");
const aliceView = await (await api("Alice", T)).json();
ok(aliceView.buildings.find((b) => b.id === b1)?.status === "hidden" && aliceView.canModerate, "owner still sees it as hidden, and can moderate");
const q = await (await api("Alice", `${T}/moderation`)).json();
ok(q.length === 1 && q[0].openReports === 3 && q[0].reports.some((r) => r.note === "rude words"), "review queue shows it with 3 reports + notes");
ok(await st("Alice", `/moderation/buildings/${b1}/decision`, POST({ action: "restore" })) === 200 && (await (await api("Bob", T)).json()).buildings.some((b) => b.id === b1 && b.status === "live"), "restore → live again for everyone");
ok((await (await api("Alice", `${T}/moderation`)).json()).length === 0, "queue empty after decision");
await api("Carol", `/buildings/${b2}/report`, POST({ reason: "spam" }));
ok(await st("Alice", `/moderation/buildings/${b2}/decision`, POST({ action: "remove" })) === 200 && await st("Bob", `/buildings/${b2}`) === 404, "remove → building deleted");
ok(sql(`select count(*) from events where town_id='${town.id}' and payload->>'summary' like '%removed by the town council'`) === "1", "removal logged for the Gazette");

console.log("— Main Street moderation needs a site admin");
const main = (await (await api("Eve", "/towns")).json()).find((t) => t.visibility === "public");
ok(await st("Eve", `/towns/${main.id}/moderation`) === 403, "non-admin → 403");
sql(`update users set is_admin=true where id='${ids.Eve}'`);
ok(await st("Eve", `/towns/${main.id}/moderation`) === 200, "admin → 200");

console.log("— input hardening");
const bomb = await png("#fff", 10000, 10000);
await api("Alice", `${T}/plots/9/9/hold`, { method: "POST" });
const bs = await api("Alice", `${T}/buildings`, POST({ x: 9, y: 9, image: bomb, strokes: [] }));
ok(bs.status === 400, `decompression bomb (10000×10000 px in ${Math.round(bomb.length / 1024)} KB) → ${bs.status}`);
ok(await st("Alice", `${T}/buildings`, POST({ x: 9, y: 9, image: "data:image/png;base64," + Buffer.from("GIF89a....").toString("base64"), strokes: [] })) === 400, "non-PNG bytes → 400");
ok(await guest("x1", { displayName: "Admin" }) === 400 && await guest("x2", { displayName: "fuuuck you" }) === 400 && await guest("x3", { displayName: "free-robux.example" }) === 400, "display names: staff impersonation, profanity (with leetspeak), links → 400");
ok(await st("Alice", "/towns", POST({ name: "Sh1t Town" })) === 400, "town names filtered too");
ok(await st("Alice", "/towns", { ...POST({ name: "Fine Town" }), headers: { origin: "https://evil.example" } }) === 403, "cross-site POST (foreign Origin) → 403");
const key = redis("--scan --pattern 'rl:guest:*'").split("\n")[0];
redis(`set '${key}' 100000 EX 60`);
ok(await guest("flood") === 429, "guest-creation rate limit → 429");
redis(`del '${key}'`);

console.log("— headers");
const h = await fetch(B + "/me", { headers: { cookie: jar.Alice } });
ok(h.headers.get("x-content-type-options") === "nosniff" && !h.headers.get("x-powered-by") && /frame-ancestors 'none'/.test(h.headers.get("content-security-policy")), "API: nosniff, no x-powered-by, CSP frame-ancestors none");
const page = await fetch(WEB + "/");
const csp = page.headers.get("content-security-policy") ?? "";
const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
const html = await page.text();
const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
ok(nonce && /'strict-dynamic'/.test(csp) && /object-src 'none'/.test(csp) && /frame-ancestors 'none'/.test(csp), "web: nonce CSP with strict-dynamic, object-src none, frame-ancestors none");
ok(scripts.length > 0 && scripts.every((s) => s.includes(`nonce="${nonce}"`)), `web: all ${scripts.length} <script> tags carry the nonce`);

finish();
