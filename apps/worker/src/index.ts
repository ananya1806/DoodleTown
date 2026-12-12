import fs from "node:fs/promises";
import path from "node:path";
import { Queue, Worker } from "bullmq";
import { Emitter } from "@socket.io/redis-emitter";
import { Redis } from "ioredis";
import pg from "pg";
import sharp from "sharp";
import { QuotaError, embed, matchesChallenge, readCreature, readDrawing, summarizeChat, toVector, writeChallenge, writeGazette } from "@doodle/ai";
import {
  EV, JOB_CHALLENGE_ALL, JOB_READ_CREATURE, JOB_GAZETTE_ALL, JOB_READ_DRAWING, JOB_SUMMARIZE_CHAT, JOB_WRITE_CHALLENGE, JOB_WRITE_GAZETTE, QUEUE_AI,
  type Challenge,
} from "@doodle/shared";

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? path.resolve(import.meta.dirname, "../../../uploads");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const connection = new Redis(process.env.REDIS_URL ?? "redis://localhost:6380", { maxRetriesPerRequest: null });

const emitter = new Emitter(connection);
const queue = new Queue(QUEUE_AI, { connection });
const TZ = process.env.TOWN_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()); // YYYY-MM-DD

async function logEvent(townId: string, type: string, payload: Record<string, unknown> & { summary: string }) {
  await pool.query("INSERT INTO events (town_id, type, payload) VALUES ($1,$2,$3)", [townId, type, JSON.stringify(payload)]);
}

async function reject(id: string, reason: string) {
  const { rows } = await pool.query(
    "UPDATE buildings SET status='rejected', reject_reason=$2 WHERE id=$1 RETURNING town_id, owner_id, x, y", [id, reason.slice(0, 200)]);
  if (!rows[0]) return;
  await connection.del(`rl:build:${rows[0].owner_id}`); // a rejected drawing doesn't burn the cooldown
  // Only the owner hears why; everyone else just sees the building vanish.
  emitter.to(`user:${rows[0].owner_id}`).emit(EV.buildingRejected, { id, reason: reason.slice(0, 200) });
  emitter.to(`town:${rows[0].town_id}`).emit(EV.buildingRemoved, { id, onlyIfNotOwner: rows[0].owner_id });
}

async function readDrawingJob(buildingId: string) {
  const { rows } = await pool.query("SELECT image_key, status FROM buildings WHERE id=$1", [buildingId]);
  if (!rows[0] || rows[0].status !== "analyzing") return; // idempotent
  const png = await fs.readFile(path.join(UPLOAD_DIR, rows[0].image_key));
  const result = await readDrawing(png.toString("base64"));
  if (!result.ok) return reject(buildingId, result.reason);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO residents (building_id, name, personality, quirk, voice) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (building_id) DO NOTHING`,
      [buildingId, result.resident.name, JSON.stringify(result.resident.personality), result.resident.quirk, result.resident.voice]);
    await client.query(
      `UPDATE buildings SET status='live', name=$2, description=$3, traits=$4 WHERE id=$1`,
      [buildingId, result.buildingName, result.description, JSON.stringify(result.traits)]);
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
  const t = await pool.query("SELECT town_id FROM buildings WHERE id=$1", [buildingId]);
  const townId = t.rows[0].town_id;
  await logEvent(townId, "building_built", { buildingId, buildingName: result.buildingName, resident: result.resident.name,
    kind: result.kind, summary: `${result.resident.name} moved into ${result.buildingName}` });

  // Did it answer the mayor's current challenge? (Matched on the AI's reading, not on text written in the drawing.)
  const ch = await pool.query(
    `SELECT id, title, keywords FROM challenges WHERE town_id=$1 AND now() BETWEEN starts_at AND ends_at ORDER BY starts_at DESC LIMIT 1`, [townId]);
  const c = ch.rows[0];
  if (c && matchesChallenge(c.keywords, [result.buildingName, result.kind, result.description, ...result.traits].join(" "))) {
    await pool.query("UPDATE buildings SET challenge_id=$2 WHERE id=$1", [buildingId, c.id]);
    await logEvent(townId, "challenge_answered", { buildingId, challenge: c.title,
      summary: `${result.buildingName} answered the mayor's call: "${c.title}"` });
  }
  emitter.to(`town:${t.rows[0].town_id}`).emit(EV.buildingLive, { id: buildingId });
  console.log(`building ${buildingId} live: ${result.buildingName} / ${result.resident.name}`);
}

// Turns un-summarized chat lines into 1-2 embedded memories for that resident + visitor.
async function summarizeChatJob(residentId: string, userId: string) {
  const { rows } = await pool.query(
    `SELECT id, role, text FROM chat_messages WHERE resident_id=$1 AND user_id=$2 AND NOT summarized ORDER BY created_at LIMIT 40`,
    [residentId, userId]);
  if (!rows.length) return;
  const res = await pool.query("SELECT name FROM residents WHERE id=$1", [residentId]);
  if (!res.rows[0]) return;
  const mems = await summarizeChat(res.rows[0].name, rows);
  const vecs = await Promise.all(mems.map((m) => embed(m.text)));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (let i = 0; i < mems.length; i++) {
      await client.query(`INSERT INTO memories (resident_id, user_id, text, embedding, importance) VALUES ($1,$2,$3,$4::vector,$5)`,
        [residentId, userId, mems[i].text, toVector(vecs[i]), mems[i].importance]);
    }
    await client.query("UPDATE chat_messages SET summarized=true WHERE id = ANY($1::uuid[])", [rows.map((r) => r.id)]);
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
  // Public news only says that a chat happened, never what was said or by whom.
  const town = await pool.query("SELECT b.town_id FROM residents r JOIN buildings b ON b.id=r.building_id WHERE r.id=$1", [residentId]);
  if (town.rows[0]) await logEvent(town.rows[0].town_id, "chat", { residentId, summary: `${res.rows[0].name} had a chat with a visitor` });
  console.log(`resident ${residentId}: +${mems.length} memories`);
}

// ---------------- Phase 7: creatures ----------------
async function readCreatureJob(creatureId: string) {
  const c = (await pool.query("SELECT c.*, t.grid_w, t.grid_h FROM creatures c JOIN towns t ON t.id=c.town_id WHERE c.id=$1", [creatureId])).rows[0];
  if (!c || c.status !== "analyzing") return; // idempotent
  // Creatures are transparent PNGs; the model reads them on paper like any drawing.
  const png = await sharp(await fs.readFile(path.join(UPLOAD_DIR, c.image_key))).flatten({ background: "#fffaf0" }).png().toBuffer();
  const result = await readCreature(png.toString("base64"));
  if (!result.ok) {
    await pool.query("UPDATE creatures SET status='rejected', reject_reason=$2 WHERE id=$1", [creatureId, result.reason.slice(0, 200)]);
    emitter.to(`town:${c.town_id}`).emit(EV.creatureLive, { id: creatureId });
    return;
  }
  // It moves in next to a random building (or the middle of town if there are none yet).
  const near = (await pool.query(
    "SELECT x, y, name FROM buildings WHERE town_id=$1 AND status='live' ORDER BY random() LIMIT 1", [c.town_id])).rows[0];
  const clamp = (v: number, max: number) => Math.min(max - 1, Math.max(1, v));
  const homeX = clamp((near?.x ?? c.grid_w / 2) + 0.5 + (Math.random() - 0.5) * 2, c.grid_w);
  const homeY = clamp((near?.y ?? c.grid_h / 2) + 0.5 + (Math.random() - 0.5) * 2, c.grid_h);
  await pool.query("UPDATE creatures SET status='live', name=$2, entry=$3, home_x=$4, home_y=$5 WHERE id=$1",
    [creatureId, result.creature.name, JSON.stringify(result.creature), homeX, homeY]);
  await logEvent(c.town_id, "creature_born", { creatureId, name: result.creature.name,
    summary: `A creature called the ${result.creature.name} (${result.creature.species}) was spotted wandering${near?.name ? ` near ${near.name}` : " the streets"}` });
  emitter.to(`town:${c.town_id}`).emit(EV.creatureLive, { id: creatureId });
  console.log(`creature ${creatureId} live: ${result.creature.name}`);
}

// ---------------- The Daily Doodle Gazette ----------------
async function writeGazetteJob(townId: string) {
  const t = (await pool.query("SELECT id, name FROM towns WHERE id=$1", [townId])).rows[0];
  if (!t) return;
  const date = today();
  const [events, residents, challenge] = await Promise.all([
    pool.query(`SELECT type, payload->>'summary' AS summary FROM events WHERE town_id=$1 AND created_at > now() - interval '24 hours'
                ORDER BY created_at LIMIT 60`, [townId]),
    pool.query(`SELECT r.name, b.name AS building_name, r.quirk FROM residents r JOIN buildings b ON b.id=r.building_id
                WHERE b.town_id=$1 AND b.status='live' ORDER BY random() LIMIT 20`, [townId]),
    pool.query(`SELECT title, prompt FROM challenges WHERE town_id=$1 AND now() BETWEEN starts_at AND ends_at ORDER BY starts_at DESC LIMIT 1`, [townId]),
  ]);
  const creatures = (await pool.query(
    "SELECT name, entry->>'species' AS species, entry->>'temperament' AS temperament FROM creatures WHERE town_id=$1 AND status='live' ORDER BY created_at DESC LIMIT 10", [townId])).rows;
  const content = await writeGazette({
    townName: t.name, date,
    events: events.rows.filter((e) => e.summary),
    residents: residents.rows.map((r) => ({ name: r.name, buildingName: r.building_name, quirk: r.quirk })),
    challenge: challenge.rows[0] ?? null,
    creatures: creatures.map((c) => ({ name: c.name, species: c.species, temperament: c.temperament })),
  });
  await pool.query(
    `INSERT INTO gazettes (town_id, date, content) VALUES ($1,$2,$3)
     ON CONFLICT (town_id, date) DO UPDATE SET content=EXCLUDED.content, created_at=now()`, [townId, date, JSON.stringify(content)]);
  emitter.to(`town:${townId}`).emit(EV.gazetteNew, { date, headline: content.headline });
  console.log(`gazette ${t.name} ${date}: ${content.headline}`);
}

async function gazetteAllJob() {
  // Only towns with something to report get a paper.
  const { rows } = await pool.query(`SELECT DISTINCT town_id FROM events WHERE created_at > now() - interval '24 hours'`);
  for (const r of rows) await queue.add(JOB_WRITE_GAZETTE, { townId: r.town_id }, { attempts: 2, removeOnComplete: true, removeOnFail: 100 });
}

// ---------------- Mayor's weekly challenge ----------------
async function writeChallengeJob(townId: string, replace: boolean) {
  const t = (await pool.query("SELECT id, name FROM towns WHERE id=$1", [townId])).rows[0];
  if (!t) return;
  const active = await pool.query("SELECT 1 FROM challenges WHERE town_id=$1 AND now() BETWEEN starts_at AND ends_at", [townId]);
  if (active.rowCount && !replace) return;
  const [kinds, recent] = await Promise.all([
    pool.query(`SELECT DISTINCT payload->>'kind' AS kind FROM events WHERE town_id=$1 AND type='building_built' AND payload ? 'kind' LIMIT 30`, [townId]),
    pool.query("SELECT title FROM challenges WHERE town_id=$1 ORDER BY starts_at DESC LIMIT 6", [townId]),
  ]);
  const c = await writeChallenge({ townName: t.name, buildingKinds: kinds.rows.map((r) => r.kind), recentTitles: recent.rows.map((r) => r.title) });
  // Two jobs for one town can overlap (a missed weekly run catching up while an owner asks for a new one).
  // A per-town advisory lock makes "end the old one, start the new one" atomic, so only one is ever active.
  const client = await pool.connect();
  let ins;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('challenge:' || $1))", [townId]);
    if (!replace) {
      const again = await client.query("SELECT 1 FROM challenges WHERE town_id=$1 AND now() BETWEEN starts_at AND ends_at", [townId]);
      if (again.rowCount) { await client.query("ROLLBACK"); return; }
    }
    await client.query("UPDATE challenges SET ends_at=now() WHERE town_id=$1 AND ends_at > now()", [townId]);
    ins = await client.query(
      `INSERT INTO challenges (town_id, title, prompt, keywords, ends_at) VALUES ($1,$2,$3,$4, now() + interval '7 days') RETURNING id, ends_at`,
      [townId, c.title, c.prompt, JSON.stringify(c.keywords)]);
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
  await logEvent(townId, "challenge_posted", { challenge: c.title, summary: `The mayor declared: "${c.title}"` });
  const challenge: Challenge = { id: ins.rows[0].id, title: c.title, prompt: c.prompt, endsAt: ins.rows[0].ends_at };
  emitter.to(`town:${townId}`).emit(EV.challengeNew, challenge);
  console.log(`challenge ${t.name}: ${c.title}`);
}

async function challengeAllJob() {
  // Public towns always; private towns only if someone was around in the last 30 days.
  const { rows } = await pool.query(
    `SELECT id FROM towns t WHERE visibility='public' OR EXISTS (SELECT 1 FROM events e WHERE e.town_id=t.id AND e.created_at > now() - interval '30 days')`);
  for (const r of rows) await queue.add(JOB_WRITE_CHALLENGE, { townId: r.id, replace: true }, { attempts: 2, removeOnComplete: true, removeOnFail: 100 });
}

const QUOTA_RETRY_MS = Number(process.env.QUOTA_RETRY_MS ?? 30 * 60_000);

const worker = new Worker(QUEUE_AI, async (job) => {
  try { await runJob(job); } catch (e) {
    if (!(e instanceof QuotaError)) throw e;
    // Out of AI quota: try again later instead of rejecting the drawing / dropping the memory or paper.
    await queue.add(job.name, job.data, { delay: QUOTA_RETRY_MS, attempts: job.opts.attempts, removeOnComplete: true, removeOnFail: 100 });
    console.warn(`[quota] ${job.name} postponed ${Math.round(QUOTA_RETRY_MS / 60000)} min: ${e.message}`);
  }
}, { connection, concurrency: 4 });

async function runJob(job: { name: string; data: any }) {
  if (job.name === JOB_READ_DRAWING) await readDrawingJob(job.data.buildingId);
  if (job.name === JOB_SUMMARIZE_CHAT) await summarizeChatJob(job.data.residentId, job.data.userId);
  if (job.name === JOB_WRITE_GAZETTE) await writeGazetteJob(job.data.townId);
  if (job.name === JOB_GAZETTE_ALL) await gazetteAllJob();
  if (job.name === JOB_WRITE_CHALLENGE) await writeChallengeJob(job.data.townId, !!job.data.replace);
  if (job.name === JOB_CHALLENGE_ALL) await challengeAllJob();
  if (job.name === JOB_READ_CREATURE) await readCreatureJob(job.data.creatureId);
}

worker.on("failed", async (job, err) => {
  console.error("job failed", job?.id, err.message);
  if (job?.name === JOB_READ_CREATURE && job.attemptsMade >= (job.opts.attempts ?? 1)) {
    await pool.query("UPDATE creatures SET status='rejected', reject_reason='We couldn''t read this creature. Try again!' WHERE id=$1 AND status='analyzing'", [job.data.creatureId]);
  }
  if (job?.name === JOB_READ_DRAWING && job.attemptsMade >= (job.opts.attempts ?? 1)) await reject(job.data.buildingId, "We couldn't read this drawing. Try again!");
});
// Repeating schedules live in Redis; upsert is idempotent across restarts and multiple workers.
await queue.upsertJobScheduler("daily-gazette", { pattern: process.env.GAZETTE_CRON || "0 7 * * *", tz: TZ }, { name: JOB_GAZETTE_ALL });
await queue.upsertJobScheduler("weekly-challenge", { pattern: process.env.CHALLENGE_CRON || "0 8 * * 1", tz: TZ }, { name: JOB_CHALLENGE_ALL });
console.log(`worker listening on queue "${QUEUE_AI}" (gazette + challenges scheduled, tz ${TZ})`);
