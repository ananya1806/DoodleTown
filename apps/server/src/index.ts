import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import sharp from "sharp";
import { z } from "zod";
import { BUILD_COOLDOWN_SECONDS, CreateTownBody, EV, SOUND_VERSION, designSound, GuestBody, MAIN_STREET, MAX_BUILDINGS_PER_USER, PRIVATE_TOWN_GRID, PlaceBuildingBody, type Building, type Town } from "@doodle/shared";
import { migrate, pool } from "./db";
import { enqueueReadDrawing } from "./queue";
import { IORedis } from "./redis";
import { emitTown, initRealtime } from "./realtime";
import { chatRouter } from "./chat";
import { activeChallenge, canPublish, newsRouter } from "./news";
import { enqueueChallenge } from "./queue";
import { canModerate, moderationRouter } from "./moderation";
import { creaturesRouter, listCreatures } from "./creatures";
import { checkPublicName, originCheck, rateLimit, securityHeaders } from "./security";

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? path.resolve(import.meta.dirname, "../../../uploads");
const COOKIE = "dt_uid";
const SECRET = process.env.SESSION_SECRET ?? "dev-secret";

class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
type Handler = (req: Request, res: Response) => Promise<unknown>;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", "loopback"); // the Next.js proxy on localhost forwards the real client IP
app.use(securityHeaders);
app.use(originCheck);
app.use(express.json({ limit: "4mb" }));
app.use(cookieParser(SECRET));

// ---- auth (guest sessions via signed cookie) ----
const uid = (req: Request): string => {
  const id = req.signedCookies?.[COOKIE];
  if (typeof id !== "string" || !z.string().uuid().safeParse(id).success) throw new HttpError(401, "Not signed in");
  return id;
};

app.post("/auth/guest", h(async (req, res) => {
  if (!(await rateLimit(`guest:${req.ip}`, Number(process.env.GUESTS_PER_HOUR ?? 30), 3600))) {
    throw new HttpError(429, "Too many new guests from your network. Try again later.");
  }
  const body = GuestBody.parse(req.body ?? {});
  const bad = body.displayName && checkPublicName(body.displayName);
  if (bad) throw new HttpError(400, bad);
  const name = body.displayName ?? `Guest ${crypto.randomInt(1000, 9999)}`;
  const { rows } = await pool.query("INSERT INTO users (display_name) VALUES ($1) RETURNING id, display_name, is_guest", [name]);
  res.cookie(COOKIE, rows[0].id, {
    httpOnly: true, sameSite: "lax", signed: true, maxAge: 365 * 24 * 3600 * 1000,
    secure: (process.env.WEB_ORIGIN ?? "").startsWith("https://"), // HTTPS-only once deployed behind TLS
  });
  res.json({ id: rows[0].id, displayName: rows[0].display_name, isGuest: rows[0].is_guest });
}));

app.get("/me", h(async (req, res) => {
  const { rows } = await pool.query("SELECT id, display_name, is_guest FROM users WHERE id=$1", [uid(req)]);
  if (!rows[0]) throw new HttpError(401, "Unknown user");
  res.json({ id: rows[0].id, displayName: rows[0].display_name, isGuest: rows[0].is_guest });
}));

// ---- towns ----
const toTown = (r: any): Town => ({
  id: r.id, name: r.name, visibility: r.visibility, gridW: r.grid_w, gridH: r.grid_h,
  role: r.role ?? null, inviteCode: r.role ? r.invite_code : null,
});

async function townFor(townId: string, userId: string) {
  if (!z.string().uuid().safeParse(townId).success) throw new HttpError(404, "Town not found");
  const { rows } = await pool.query(
    `SELECT t.*, m.role FROM towns t LEFT JOIN town_members m ON m.town_id=t.id AND m.user_id=$2 WHERE t.id=$1`, [townId, userId]);
  const t = rows[0];
  if (!t) throw new HttpError(404, "Town not found");
  if (t.visibility === "private" && !t.role) throw new HttpError(403, "Not a member of this town");
  return t;
}

app.get("/towns", h(async (req, res) => {
  const id = uid(req);
  const { rows } = await pool.query(
    `SELECT t.*, m.role FROM towns t LEFT JOIN town_members m ON m.town_id=t.id AND m.user_id=$1
     WHERE t.visibility='public' OR m.user_id IS NOT NULL ORDER BY t.visibility, t.created_at`, [id]);
  res.json(rows.map(toTown));
}));

app.post("/towns", h(async (req, res) => {
  const id = uid(req);
  const { name } = CreateTownBody.parse(req.body);
  const bad = checkPublicName(name);
  if (bad) throw new HttpError(400, bad);
  if (!(await rateLimit(`towns:${id}`, 10, 24 * 3600))) throw new HttpError(429, "Too many new towns today");
  const invite = crypto.randomBytes(6).toString("base64url");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const t = await client.query(
      `INSERT INTO towns (name, visibility, invite_code, owner_id, grid_w, grid_h) VALUES ($1,'private',$2,$3,$4,$5) RETURNING *`,
      [name, invite, id, PRIVATE_TOWN_GRID.gridW, PRIVATE_TOWN_GRID.gridH]);
    await client.query(`INSERT INTO town_members (town_id, user_id, role) VALUES ($1,$2,'owner')`, [t.rows[0].id, id]);
    await client.query("COMMIT");
    await enqueueChallenge(t.rows[0].id, false); // every new town starts with a mayor's challenge
    res.status(201).json(toTown({ ...t.rows[0], role: "owner" }));
  } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
}));

app.post("/towns/join/:code", h(async (req, res) => {
  const id = uid(req);
  const { rows } = await pool.query("SELECT * FROM towns WHERE invite_code=$1", [req.params.code]);
  if (!rows[0]) throw new HttpError(404, "Invalid invite code");
  await pool.query(`INSERT INTO town_members (town_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING`, [rows[0].id, id]);
  res.json(toTown(await townFor(rows[0].id, id)));
}));

const toBuilding = (r: any): Building => ({
  id: r.id, x: r.x, y: r.y, ownerId: r.owner_id, status: r.status, name: r.name, description: r.description,
  imageUrl: `/api/files/${r.image_key}`, rejectReason: r.reject_reason, challenge: r.challenge_title ?? null, sound: r.sound ?? null,
  resident: r.res_id ? { id: r.res_id, name: r.res_name, personality: r.res_personality, quirk: r.res_quirk, voice: r.res_voice } : null,
});

const BUILDING_SELECT = `SELECT b.*, r.id AS res_id, r.name AS res_name, r.personality AS res_personality,
  r.quirk AS res_quirk, r.voice AS res_voice, c.title AS challenge_title
  FROM buildings b LEFT JOIN residents r ON r.building_id=b.id LEFT JOIN challenges c ON c.id=b.challenge_id`;

app.get("/towns/:id", h(async (req, res) => {
  const userId = uid(req);
  const t = await townFor(req.params.id, userId);
  // Rejected and hidden buildings are only visible to their owner (so they see why); never to others.
  const { rows } = await pool.query(
    `${BUILDING_SELECT} WHERE b.town_id=$1 AND (b.status NOT IN ('rejected','hidden') OR b.owner_id=$2) ORDER BY b.created_at`, [t.id, userId]);
  const holds = await pool.query(
    `SELECT h.x, h.y, h.user_id, h.expires_at, u.display_name FROM plot_holds h JOIN users u ON u.id=h.user_id
     WHERE h.town_id=$1 AND h.expires_at > now()`, [t.id]);
  res.json({
    town: toTown(t), buildings: rows.map(toBuilding),
    challenge: await activeChallenge(t.id), canPublish: canPublish(t), canModerate: await canModerate(t, userId),
    creatures: await listCreatures(t.id, userId),
    holds: holds.rows.map((r) => ({ x: r.x, y: r.y, userId: r.user_id, userName: r.display_name, expiresAt: r.expires_at })),
  });
}));

// ---- plots + buildings ----
function checkCell(t: any, x: number, y: number) {
  if (x >= t.grid_w || y >= t.grid_h) throw new HttpError(400, "Plot is outside the map");
}

const cooldownKey = (userId: string) => `rl:build:${userId}`;

// Main Street only: max 3 buildings per user, 1 build every 5 minutes.
async function checkBuildLimits(t: any, userId: string) {
  if (t.visibility !== "public") return;
  const n = await pool.query("SELECT count(*)::int AS n FROM buildings WHERE town_id=$1 AND owner_id=$2 AND status<>'rejected'", [t.id, userId]);
  if (n.rows[0].n >= MAX_BUILDINGS_PER_USER) throw new HttpError(429, `You already have ${MAX_BUILDINGS_PER_USER} buildings on ${t.name}`);
  const ttl = await IORedis.ttl(cooldownKey(userId));
  if (ttl > 0) throw new HttpError(429, `Slow down! You can build again in ${Math.ceil(ttl / 60)} min`);
}

app.post("/towns/:id/plots/:x/:y/hold", h(async (req, res) => {
  const userId = uid(req);
  const t = await townFor(req.params.id, userId);
  const x = Number(req.params.x), y = Number(req.params.y);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) throw new HttpError(400, "Bad plot");
  checkCell(t, x, y);
  await checkBuildLimits(t, userId);
  const taken = await pool.query("SELECT 1 FROM buildings WHERE town_id=$1 AND x=$2 AND y=$3", [t.id, x, y]);
  if (taken.rowCount) throw new HttpError(409, "That plot already has a building");
  await pool.query("DELETE FROM plot_holds WHERE expires_at < now()");
  // Atomic: insert, or extend only if the existing hold is ours. No row back => someone else holds it.
  const r = await pool.query(
    `INSERT INTO plot_holds (town_id,x,y,user_id,expires_at) VALUES ($1,$2,$3,$4, now() + interval '10 minutes')
     ON CONFLICT (town_id,x,y) DO UPDATE SET expires_at = EXCLUDED.expires_at WHERE plot_holds.user_id = EXCLUDED.user_id
     RETURNING expires_at`, [t.id, x, y, userId]);
  if (!r.rowCount) throw new HttpError(409, "Someone else is drawing on that plot");
  const who = await pool.query("SELECT display_name FROM users WHERE id=$1", [userId]);
  emitTown(t.id, EV.plotHeld, { x, y, userId, userName: who.rows[0].display_name, expiresAt: r.rows[0].expires_at });
  res.json({ expiresAt: r.rows[0].expires_at });
}));

app.post("/towns/:id/plots/:x/:y/release", h(async (req, res) => {
  const userId = uid(req);
  const r = await pool.query("DELETE FROM plot_holds WHERE town_id=$1 AND x=$2 AND y=$3 AND user_id=$4 RETURNING 1",
    [req.params.id, Number(req.params.x), Number(req.params.y), userId]);
  if (r.rowCount) emitTown(req.params.id, EV.plotReleased, { x: Number(req.params.x), y: Number(req.params.y) });
  res.status(204).end();
}));

app.post("/towns/:id/buildings", h(async (req, res) => {
  const userId = uid(req);
  const t = await townFor(req.params.id, userId);
  const body = PlaceBuildingBody.parse(req.body);
  checkCell(t, body.x, body.y);
  await checkBuildLimits(t, userId);

  const raw = Buffer.from(body.image.slice("data:image/png;base64,".length), "base64");
  if (raw.length > 2 * 1024 * 1024) throw new HttpError(413, "Image too large (max 2 MB)");
  let png: Buffer;
  try {
    // limitInputPixels guards against decompression bombs (tiny file, enormous canvas).
    const meta = await sharp(raw, { limitInputPixels: 4096 * 4096 }).metadata();
    if (meta.format !== "png") throw new Error("not png");
    // Re-encode: strips metadata and anything odd smuggled into the file.
    png = await sharp(raw, { limitInputPixels: 4096 * 4096 }).resize(512, 512, { fit: "inside" }).flatten({ background: "#fffaf0" }).png().toBuffer();
  } catch { throw new HttpError(400, "Invalid image"); }

  const id = crypto.randomUUID();
  const imageKey = `buildings/${id}.png`, strokesKey = `buildings/${id}.strokes.json`;
  await fs.mkdir(path.join(UPLOAD_DIR, "buildings"), { recursive: true });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const hold = await client.query(
      "DELETE FROM plot_holds WHERE town_id=$1 AND x=$2 AND y=$3 AND user_id=$4 AND expires_at > now() RETURNING 1",
      [t.id, body.x, body.y, userId]);
    if (!hold.rowCount) throw new HttpError(409, "Your hold on this plot expired — pick it again");
    await client.query(
      `INSERT INTO buildings (id, town_id, x, y, owner_id, image_key, strokes_key, sound) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, t.id, body.x, body.y, userId, imageKey, strokesKey, JSON.stringify(designSound(body.strokes, id))]);
    await client.query("COMMIT");
  } catch (e: any) {
    await client.query("ROLLBACK");
    if (e?.code === "23505") throw new HttpError(409, "That plot already has a building"); // UNIQUE(town_id,x,y)
    throw e;
  } finally { client.release(); }

  if (t.visibility === "public") await IORedis.set(cooldownKey(userId), "1", "EX", BUILD_COOLDOWN_SECONDS);
  await fs.writeFile(path.join(UPLOAD_DIR, imageKey), png);
  await fs.writeFile(path.join(UPLOAD_DIR, strokesKey), JSON.stringify(body.strokes));
  await enqueueReadDrawing(id);
  const { rows } = await pool.query(`${BUILDING_SELECT} WHERE b.id=$1`, [id]);
  emitTown(t.id, EV.plotReleased, { x: body.x, y: body.y });
  emitTown(t.id, EV.buildingAnalyzing, toBuilding(rows[0]));
  res.status(201).json(toBuilding(rows[0]));
}));

// Owner of the building or of the town may remove it.
app.delete("/buildings/:id", h(async (req, res) => {
  const userId = uid(req);
  if (!z.string().uuid().safeParse(req.params.id).success) throw new HttpError(404, "Not found");
  const { rows } = await pool.query(
    `SELECT b.id, b.town_id, b.owner_id, b.name, b.status, t.owner_id AS town_owner FROM buildings b JOIN towns t ON t.id=b.town_id WHERE b.id=$1`, [req.params.id]);
  const b = rows[0];
  if (!b) throw new HttpError(404, "Not found");
  await townFor(b.town_id, userId);
  if (b.owner_id !== userId && b.town_owner !== userId) throw new HttpError(403, "Only the builder or the town owner can remove this");
  await pool.query("DELETE FROM buildings WHERE id=$1", [b.id]);
  if (b.status === "live") {
    await pool.query(`INSERT INTO events (town_id, type, payload) VALUES ($1, 'building_removed', $2)`,
      [b.town_id, JSON.stringify({ buildingId: b.id, summary: `${b.name ?? "A building"} was demolished` })]);
  }
  emitTown(b.town_id, EV.buildingRemoved, { id: b.id });
  res.status(204).end();
}));

app.get("/buildings/:id", h(async (req, res) => {
  const userId = uid(req);
  if (!z.string().uuid().safeParse(req.params.id).success) throw new HttpError(404, "Not found");
  const { rows } = await pool.query(`${BUILDING_SELECT} WHERE b.id=$1`, [req.params.id]);
  if (!rows[0]) throw new HttpError(404, "Not found");
  await townFor(rows[0].town_id, userId); // authorization: must be able to see the town
  if (["rejected", "hidden"].includes(rows[0].status) && rows[0].owner_id !== userId) throw new HttpError(404, "Not found");
  res.json(toBuilding(rows[0]));
}));

app.use(chatRouter({ uid, townFor, h, HttpError }));
app.use(moderationRouter({ uid, townFor, h, HttpError, toBuilding, BUILDING_SELECT }));
app.use(creaturesRouter({ uid, townFor, h, HttpError, uploadDir: UPLOAD_DIR }));

// Drawings are served only to people allowed to see the town (no public static folder: private towns,
// rejected and hidden drawings stay private, and strokes JSON is never served).
app.get("/files/buildings/:file", h(async (req, res) => {
  const m = /^([0-9a-f-]{36})\.png$/.exec(req.params.file);
  if (!m) throw new HttpError(404, "Not found");
  const userId = uid(req);
  const { rows } = await pool.query("SELECT town_id, owner_id, status, image_key FROM buildings WHERE id=$1", [m[1]]);
  const b = rows[0];
  if (!b) throw new HttpError(404, "Not found");
  const t = await townFor(b.town_id, userId);
  if (["rejected", "hidden"].includes(b.status) && b.owner_id !== userId && !(await canModerate(t, userId))) throw new HttpError(404, "Not found");
  res.set({ "Content-Type": "image/png", "Cache-Control": "private, max-age=3600", "Content-Security-Policy": "default-src 'none'; sandbox" });
  res.sendFile(path.join(UPLOAD_DIR, b.image_key));
}));
app.use(newsRouter({ uid, townFor, h, HttpError }));

// ---- errors ----
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof z.ZodError) return res.status(400).json({ error: "Invalid request", issues: err.issues });
  console.error(err);
  res.status(500).json({ error: "Server error" });
});

async function seedMainStreet() {
  const r = await pool.query("SELECT 1 FROM towns WHERE visibility='public' AND name=$1", [MAIN_STREET.name]);
  if (!r.rowCount) {
    await pool.query(`INSERT INTO towns (name, visibility, grid_w, grid_h) VALUES ($1,'public',$2,$3)`,
      [MAIN_STREET.name, MAIN_STREET.gridW, MAIN_STREET.gridH]);
    console.log("seeded Main Street");
  }
  const main = await pool.query("SELECT id FROM towns WHERE visibility='public' AND name=$1", [MAIN_STREET.name]);
  await enqueueChallenge(main.rows[0].id, false); // no-op if one is already running
}

// Buildings from before Phase 6, or with a loop from an older mapping, get it (re)computed from their saved strokes.
async function backfillSounds() {
  const { rows } = await pool.query(
    "SELECT id, strokes_key FROM buildings WHERE sound IS NULL OR coalesce((sound->>'v')::int, 0) < $1", [SOUND_VERSION]);
  for (const r of rows) {
    let strokes = [];
    try { strokes = JSON.parse(await fs.readFile(path.join(UPLOAD_DIR, r.strokes_key), "utf8")); } catch { /* missing file: seed-only loop */ }
    await pool.query("UPDATE buildings SET sound=$2 WHERE id=$1", [r.id, JSON.stringify(designSound(Array.isArray(strokes) ? strokes : [], r.id))]);
  }
  if (rows.length) console.log(`sound: computed loops for ${rows.length} buildings (v${SOUND_VERSION})`);
}

await migrate();
await seedMainStreet();
await backfillSounds();
await fs.mkdir(UPLOAD_DIR, { recursive: true });
const port = Number(process.env.SERVER_PORT ?? 4000);
const server = http.createServer(app);
// Outlive the idle timeouts of clients that pool connections (the Next proxy, fetch), so a reused socket
// isn't closed under them; Node's 5s default causes sporadic ECONNRESETs.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
initRealtime(server, SECRET, async (townId, userId) => { await townFor(townId, userId); return true; });
server.listen(port, () => console.log(`server on :${port}`));
