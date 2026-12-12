// Phase 7: Exquisite Corpse creatures. Three players draw head / body / legs in order; each sees only the bottom strip
// of the part above. The parts are stitched into one creature, read by the AI, and released into the town.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import sharp from "sharp";
import { z } from "zod";
import {
  CLAIM_MINUTES, CreateRoomBody, EV, PART_H, PART_W, PARTS, PartBody, STRIP_H,
  type Creature, type CreatureRoom, type RoomSlot,
} from "@doodle/shared";
import { pool } from "./db";
import { canModerate } from "./moderation";
import { enqueueReadCreature } from "./queue";
import { emitTown } from "./realtime";
import { rateLimit } from "./security";

type Deps = {
  uid: (req: Request) => string;
  townFor: (townId: string, userId: string) => Promise<any>;
  h: (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;
  HttpError: new (status: number, msg: string) => Error;
  uploadDir: string;
};

const toCreature = (r: any, makers: string[]): Creature => ({
  id: r.id, name: r.name, status: r.status, imageUrl: `/api/files/creatures/${r.id}.png`, entry: r.entry ?? null,
  homeX: r.home_x, homeY: r.home_y, rejectReason: r.reject_reason, makers, createdAt: r.created_at,
});

/** Live creatures of a town, plus any you helped make (so you can see "analyzing" / why it was rejected). */
export async function listCreatures(townId: string, userId: string): Promise<Creature[]> {
  const { rows } = await pool.query(
    `SELECT c.*, array_agg(u.display_name ORDER BY p.slot) AS makers, bool_or(p.user_id = $2) AS mine
     FROM creatures c JOIN creature_parts p ON p.room_id = c.room_id JOIN users u ON u.id = p.user_id
     WHERE c.town_id = $1 GROUP BY c.id HAVING c.status = 'live' OR bool_or(p.user_id = $2) ORDER BY c.created_at`, [townId, userId]);
  return rows.map((r) => toCreature(r, [...new Set<string>(r.makers)]));
}

export function creaturesRouter({ uid, townFor, h, HttpError, uploadDir }: Deps) {
  const r = express.Router();
  const uuid = (s: string) => { if (!z.string().uuid().safeParse(s).success) throw new HttpError(404, "Not found"); return s; };
  const file = (key: string) => path.join(uploadDir, key);

  async function roomView(roomId: string, userId: string, withGuide: boolean): Promise<CreatureRoom> {
    const room = (await pool.query("SELECT * FROM creature_rooms WHERE id=$1", [roomId])).rows[0];
    const parts = (await pool.query(
      `SELECT p.*, u.display_name, (p.status='claimed' AND p.claim_expires_at > now()) AS active
       FROM creature_parts p JOIN users u ON u.id = p.user_id WHERE p.room_id=$1`, [roomId])).rows;
    const slots: RoomSlot[] = PARTS.map((part, i) => {
      const p = parts.find((x) => x.slot === i && (x.status === "done" || x.active));
      return { part, state: !p ? "open" : p.status === "done" ? "done" : "drawing", by: p?.display_name ?? null, mine: p?.user_id === userId };
    });
    const mine = parts.find((x) => x.user_id === userId && x.active);
    let guide: string | null = null;
    if (withGuide && mine && mine.slot > 0) {
      const above = parts.find((x) => x.slot === mine.slot - 1 && x.status === "done");
      if (above?.strip_key) guide = "data:image/png;base64," + (await fs.readFile(file(above.strip_key))).toString("base64");
    }
    const creature = (await pool.query("SELECT id FROM creatures WHERE room_id=$1", [roomId])).rows[0];
    return { id: room.id, mode: room.mode, status: room.status, createdBy: room.created_by, slots,
      myTurn: mine ? PARTS[mine.slot] : null, guide, creatureId: creature?.id ?? null };
  }

  async function roomFor(roomId: string, userId: string) {
    const room = (await pool.query("SELECT * FROM creature_rooms WHERE id=$1", [uuid(roomId)])).rows[0];
    if (!room) throw new HttpError(404, "Not found");
    await townFor(room.town_id, userId); // authorization: must be able to see the town
    return room;
  }

  r.post("/towns/:id/creature-rooms", h(async (req, res) => {
    const userId = uid(req);
    const t = await townFor(req.params.id, userId);
    const { mode } = CreateRoomBody.parse(req.body);
    if (!(await rateLimit(`rooms:${userId}`, 10, 24 * 3600))) throw new HttpError(429, "That's a lot of creatures for one day!");
    const room = (await pool.query(
      "INSERT INTO creature_rooms (town_id, created_by, mode) VALUES ($1,$2,$3) RETURNING id", [t.id, userId, mode])).rows[0];
    emitTown(t.id, EV.creatureRoom, { roomId: room.id });
    res.status(201).json(await roomView(room.id, userId, true));
  }));

  r.get("/towns/:id/creature-rooms", h(async (req, res) => {
    const userId = uid(req);
    const t = await townFor(req.params.id, userId);
    const { rows } = await pool.query(
      `(SELECT id FROM creature_rooms WHERE town_id=$1 AND status='drawing' AND created_at > now() - interval '2 days' ORDER BY created_at DESC LIMIT 20)
       UNION ALL (SELECT id FROM creature_rooms WHERE town_id=$1 AND status='complete' ORDER BY created_at DESC LIMIT 6)`, [t.id]);
    res.json(await Promise.all(rows.map((x) => roomView(x.id, userId, false))));
  }));

  r.get("/creature-rooms/:id", h(async (req, res) => {
    const userId = uid(req);
    const room = await roomFor(req.params.id, userId);
    res.json(await roomView(room.id, userId, true));
  }));

  r.post("/creature-rooms/:id/claim", h(async (req, res) => {
    const userId = uid(req);
    const room0 = await roomFor(req.params.id, userId);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const room = (await client.query("SELECT * FROM creature_rooms WHERE id=$1 FOR UPDATE", [room0.id])).rows[0]; // one claim at a time
      if (room.status !== "drawing") throw new HttpError(409, "This creature is already finished");
      await client.query("DELETE FROM creature_parts WHERE room_id=$1 AND status='claimed' AND claim_expires_at < now()", [room.id]);
      const parts = (await client.query("SELECT * FROM creature_parts WHERE room_id=$1", [room.id])).rows;
      const active = parts.find((p) => p.status === "claimed");
      if (active && active.user_id !== userId) throw new HttpError(409, `Someone is drawing the ${PARTS[active.slot]} right now`);
      if (!active) {
        if (room.mode === "solo" && room.created_by !== userId) throw new HttpError(403, "This is someone's solo creature");
        if (room.mode === "party" && parts.some((p) => p.user_id === userId)) {
          throw new HttpError(403, "In a party creature everyone draws a different part. Start a solo creature to draw all three yourself.");
        }
        const next = parts.filter((p) => p.status === "done").length; // strictly in order: head, then body, then legs
        await client.query(
          `INSERT INTO creature_parts (room_id, slot, user_id, status, claim_expires_at) VALUES ($1,$2,$3,'claimed', now() + make_interval(mins => $4))`,
          [room.id, next, userId, CLAIM_MINUTES]);
      } else {
        await client.query("UPDATE creature_parts SET claim_expires_at = now() + make_interval(mins => $3) WHERE room_id=$1 AND slot=$2",
          [room.id, active.slot, CLAIM_MINUTES]);
      }
      await client.query("COMMIT");
    } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
    emitTown(room0.town_id, EV.creatureRoom, { roomId: room0.id });
    res.json(await roomView(room0.id, userId, true));
  }));

  r.post("/creature-rooms/:id/release", h(async (req, res) => {
    const userId = uid(req);
    const room = await roomFor(req.params.id, userId);
    await pool.query("DELETE FROM creature_parts WHERE room_id=$1 AND user_id=$2 AND status='claimed'", [room.id, userId]);
    emitTown(room.town_id, EV.creatureRoom, { roomId: room.id });
    res.status(204).end();
  }));

  r.post("/creature-rooms/:id/parts", h(async (req, res) => {
    const userId = uid(req);
    const room0 = await roomFor(req.params.id, userId);
    const { image } = PartBody.parse(req.body);
    const raw = Buffer.from(image.slice("data:image/png;base64,".length), "base64");
    if (raw.length > 1024 * 1024) throw new HttpError(413, "Image too large");
    let png: Buffer;
    try {
      const meta = await sharp(raw, { limitInputPixels: 2048 * 2048 }).metadata();
      if (meta.format !== "png") throw new Error("not png");
      // Re-encode at exactly 512×256 with alpha (creatures are transparent so they can walk over the map).
      png = await sharp(raw, { limitInputPixels: 2048 * 2048 }).resize(PART_W, PART_H, { fit: "fill" }).ensureAlpha().png().toBuffer();
    } catch { throw new HttpError(400, "Invalid image"); }

    let creatureId: string | null = null;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM creature_rooms WHERE id=$1 FOR UPDATE", [room0.id]);
      const mine = (await client.query(
        "SELECT * FROM creature_parts WHERE room_id=$1 AND user_id=$2 AND status='claimed' AND claim_expires_at > now()", [room0.id, userId])).rows[0];
      if (!mine) throw new HttpError(409, "It's not your turn (or your 10 minutes ran out). Claim the next part first.");
      const base = `creatures/parts/${room0.id}-${mine.slot}`;
      await fs.mkdir(file("creatures/parts"), { recursive: true });
      await fs.writeFile(file(`${base}.png`), png);
      // The next artist sees only this strip from the bottom edge.
      await sharp(png).extract({ left: 0, top: PART_H - STRIP_H, width: PART_W, height: STRIP_H }).png().toFile(file(`${base}-strip.png`));
      await client.query(
        "UPDATE creature_parts SET status='done', claim_expires_at=NULL, image_key=$3, strip_key=$4 WHERE room_id=$1 AND slot=$2",
        [room0.id, mine.slot, `${base}.png`, `${base}-strip.png`]);
      if (mine.slot === PARTS.length - 1) {
        // Last part: stitch head + body + legs and release the creature.
        const parts = (await client.query("SELECT slot, image_key FROM creature_parts WHERE room_id=$1 ORDER BY slot", [room0.id])).rows;
        creatureId = crypto.randomUUID();
        const key = `creatures/${creatureId}.png`;
        const stitched = await sharp({ create: { width: PART_W, height: PART_H * 3, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite(await Promise.all(parts.map(async (p) => ({ input: await fs.readFile(file(p.image_key)), top: p.slot * PART_H, left: 0 }))))
          .png().toBuffer();
        await fs.writeFile(file(key), stitched);
        await client.query("INSERT INTO creatures (id, town_id, room_id, image_key) VALUES ($1,$2,$3,$4)", [creatureId, room0.town_id, room0.id, key]);
        await client.query("UPDATE creature_rooms SET status='complete' WHERE id=$1", [room0.id]);
      }
      await client.query("COMMIT");
    } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
    if (creatureId) await enqueueReadCreature(creatureId);
    emitTown(room0.town_id, EV.creatureRoom, { roomId: room0.id });
    res.json(await roomView(room0.id, userId, true));
  }));

  // Makers or the town's moderator can send a creature away.
  r.delete("/creatures/:id", h(async (req, res) => {
    const userId = uid(req);
    const c = (await pool.query("SELECT * FROM creatures WHERE id=$1", [uuid(req.params.id)])).rows[0];
    if (!c) throw new HttpError(404, "Not found");
    const t = await townFor(c.town_id, userId);
    const maker = (await pool.query("SELECT 1 FROM creature_parts WHERE room_id=$1 AND user_id=$2", [c.room_id, userId])).rowCount;
    if (!maker && !(await canModerate(t, userId))) throw new HttpError(403, "Only its makers or a moderator can do that");
    await pool.query("DELETE FROM creatures WHERE id=$1", [c.id]);
    emitTown(c.town_id, EV.creatureRemoved, { id: c.id });
    res.status(204).end();
  }));

  // Stitched creature images: same rules as buildings. Individual parts are never served.
  r.get("/files/creatures/:file", h(async (req, res) => {
    const m = /^([0-9a-f-]{36})\.png$/.exec(req.params.file);
    if (!m) throw new HttpError(404, "Not found");
    const userId = uid(req);
    const c = (await pool.query("SELECT * FROM creatures WHERE id=$1", [m[1]])).rows[0];
    if (!c) throw new HttpError(404, "Not found");
    const t = await townFor(c.town_id, userId);
    if (c.status === "rejected") {
      const maker = (await pool.query("SELECT 1 FROM creature_parts WHERE room_id=$1 AND user_id=$2", [c.room_id, userId])).rowCount;
      if (!maker && !(await canModerate(t, userId))) throw new HttpError(404, "Not found");
    }
    res.set({ "Content-Type": "image/png", "Cache-Control": "private, max-age=3600", "Content-Security-Policy": "default-src 'none'; sandbox" });
    res.sendFile(file(c.image_key));
  }));

  return r;
}
