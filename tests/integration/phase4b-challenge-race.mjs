// Regression: overlapping challenge jobs for one town must leave exactly one active challenge.
import { Queue, Redis, finish, guest, json, ok, POST, sleep, sql } from "./_lib.mjs";
await guest("Mayor");
const town = await json("Mayor", "/towns", POST({ name: "Race Town" }));
const q = new Queue("ai", { connection: new Redis(process.env.REDIS_URL ?? "redis://localhost:6380", { maxRetriesPerRequest: null }) });
await Promise.all(Array.from({ length: 6 }, () => q.add("write-challenge", { townId: town.id, replace: true }, { removeOnComplete: true })));
await sleep(3000);
const active = sql(`select count(*) from challenges where town_id='${town.id}' and now() between starts_at and ends_at`);
const total = sql(`select count(*) from challenges where town_id='${town.id}'`);
ok(active === "1", `6 overlapping challenge jobs → ${active} active (of ${total} written)`);
await q.close();
finish();
