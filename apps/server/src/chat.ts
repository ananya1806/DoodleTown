import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { QuotaError, chatStream, embed, toVector, type ChatContext } from "@doodle/ai";
import { ChatBody, DAILY_CHAT_CAP, creaturePosition, type ChatMessage } from "@doodle/shared";
import { pool } from "./db";
import { enqueueSummarize } from "./queue";
import { IORedis } from "./redis";

type Deps = {
  uid: (req: Request) => string;
  townFor: (townId: string, userId: string) => Promise<any>;
  h: (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;
  HttpError: new (status: number, msg: string) => Error;
};

const GREETING = /^(hi|hello|hey|yo|hiya|howdy|good (morning|afternoon|evening))( there)?$/;
const capKey = (userId: string) => `chatcap:${userId}:${new Date().toISOString().slice(0, 10)}`;

export function chatRouter({ uid, townFor, h, HttpError }: Deps) {
  const r = express.Router();

  async function loadResident(residentId: string, userId: string) {
    if (!z.string().uuid().safeParse(residentId).success) throw new HttpError(404, "Resident not found");
    const { rows } = await pool.query(
      `SELECT r.*, b.id AS building_id, b.name AS building_name, b.description, b.town_id, b.x, b.y, b.status
       FROM residents r JOIN buildings b ON b.id = r.building_id WHERE r.id=$1`, [residentId]);
    if (!rows[0] || rows[0].status !== "live") throw new HttpError(404, "Resident not found");
    await townFor(rows[0].town_id, userId); // authorization
    return rows[0];
  }

  r.get("/residents/:id/chat", h(async (req, res) => {
    const userId = uid(req);
    const resident = await loadResident(req.params.id, userId);
    const { rows } = await pool.query(
      `SELECT id, role, text, created_at FROM (SELECT * FROM chat_messages WHERE resident_id=$1 AND user_id=$2
       ORDER BY created_at DESC LIMIT 30) m ORDER BY created_at`, [resident.id, userId]);
    const used = Number(await IORedis.get(capKey(userId))) || 0;
    res.json({
      messages: rows.map((m): ChatMessage => ({ id: m.id, role: m.role, text: m.text, createdAt: m.created_at })),
      remaining: Math.max(0, DAILY_CHAT_CAP - used),
    });
  }));

  r.post("/residents/:id/chat/end", h(async (req, res) => {
    const userId = uid(req);
    const resident = await loadResident(req.params.id, userId);
    await enqueueSummarize(resident.id, userId, 0);
    res.status(204).end();
  }));

  r.post("/residents/:id/chat", h(async (req, res) => {
    const userId = uid(req);
    const { message } = ChatBody.parse(req.body);
    const resident = await loadResident(req.params.id, userId);
    const save = async (reply: string) => {
      await pool.query(
        `INSERT INTO chat_messages (resident_id, user_id, role, text, created_at) VALUES ($1,$2,'user',$3, now()), ($1,$2,'assistant',$4, now() + interval '1 ms')`,
        [resident.id, userId, message, reply]);
    };
    const memCount = (await pool.query("SELECT count(*)::int AS n FROM memories WHERE resident_id=$1 AND user_id=$2", [resident.id, userId])).rows[0].n;

    // Cost control 1: cached greeting for visitors the resident doesn't know yet (free, doesn't count toward the cap).
    const norm = message.toLowerCase().replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
    const greetKey = GREETING.test(norm) && memCount === 0 ? `greet:${resident.id}:${norm}` : null;
    if (greetKey) {
      const cached = await IORedis.get(greetKey);
      if (cached) {
        res.setHeader("X-Cache", "hit");
        res.type("text/plain").send(cached);
        await save(cached);
        return;
      }
    }

    // Cost control 2: daily message cap per user.
    const key = capKey(userId);
    const used = await IORedis.incr(key);
    if (used === 1) await IORedis.expire(key, 48 * 3600);
    if (used > DAILY_CHAT_CAP) throw new HttpError(429, `${resident.name} is tired. You've used today's ${DAILY_CHAT_CAP} messages — come back tomorrow!`);

    const user = (await pool.query("SELECT display_name FROM users WHERE id=$1", [userId])).rows[0];
    const [memories, neighbors, events, history] = await Promise.all([
      memCount === 0 ? Promise.resolve({ rows: [] as any[] }) : embed(message).then((v) => pool.query(
        `SELECT text FROM memories WHERE resident_id=$1 AND user_id=$2 ORDER BY embedding <=> $3::vector LIMIT 5`,
        [resident.id, userId, toVector(v)]),
        // No embedding (quota used up): fall back to the most recent memories rather than failing the chat.
        (e) => e instanceof QuotaError ? pool.query(
          `SELECT text FROM memories WHERE resident_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 5`, [resident.id, userId]) : Promise.reject(e)),
      pool.query(
        `SELECT r.name, b.name AS building_name, r.quirk FROM buildings b JOIN residents r ON r.building_id=b.id
         WHERE b.town_id=$1 AND b.status='live' AND b.id<>$2 AND abs(b.x-$3)<=2 AND abs(b.y-$4)<=2
         ORDER BY abs(b.x-$3)+abs(b.y-$4) LIMIT 6`, [resident.town_id, resident.building_id, resident.x, resident.y]),
      pool.query(`SELECT payload->>'summary' AS summary FROM events WHERE town_id=$1 ORDER BY created_at DESC LIMIT 10`, [resident.town_id]),
      pool.query(
        `SELECT role, text FROM (SELECT * FROM chat_messages WHERE resident_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 6) m
         ORDER BY created_at`, [resident.id, userId]),
    ]);

    // Which creatures are wandering within ~2.5 plots of this building right now (same path every client draws).
    const town = (await pool.query("SELECT grid_w, grid_h FROM towns WHERE id=$1", [resident.town_id])).rows[0];
    const roaming = (await pool.query(
      "SELECT id, name, entry, home_x, home_y FROM creatures WHERE town_id=$1 AND status='live'", [resident.town_id])).rows;
    const nearbyCreatures = roaming.filter((c) => {
      const p = creaturePosition(c.id, c.home_x, c.home_y, Date.now(), town.grid_w, town.grid_h);
      return Math.hypot(p.x - (resident.x + 0.5), p.y - (resident.y + 0.5)) <= 2.5;
    }).slice(0, 3).map((c) => ({ name: c.name, temperament: c.entry?.temperament ?? "", entry: c.entry?.entry ?? "" }));

    const ctx: ChatContext = {
      resident: { name: resident.name, personality: resident.personality, quirk: resident.quirk, voice: resident.voice,
        buildingName: resident.building_name ?? "a little building", description: resident.description ?? "" },
      visitorName: user.display_name,
      memories: memories.rows.map((m) => m.text),
      neighbors: neighbors.rows.map((n) => ({ name: n.name, buildingName: n.building_name, quirk: n.quirk })),
      events: events.rows.map((e) => e.summary).filter(Boolean),
      creatures: nearbyCreatures,
    };

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("X-Chat-Remaining", String(DAILY_CHAT_CAP - used));
    res.flushHeaders();
    let reply = "";
    try {
      for await (const chunk of chatStream(ctx, history.rows, message)) { reply += chunk; res.write(chunk); }
    } catch (e) {
      console.error("chat stream failed", e);
      if (!reply) reply = e instanceof QuotaError
        ? `*${resident.name} is fast asleep.* (The town's AI budget for today is used up. Come back tomorrow!)`
        : "…(they seem lost in thought. Try again?)";
      res.write(reply);
    }
    // Cache before ending the response, so a visitor's very next message can already hit it.
    if (greetKey && reply.trim()) await IORedis.set(greetKey, reply.trim(), "EX", 3600);
    res.end();
    await save(reply.trim());
    await enqueueSummarize(resident.id, userId);
  }));

  return r;
}
