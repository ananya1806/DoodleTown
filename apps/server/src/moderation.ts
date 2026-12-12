import express, { type NextFunction, type Request, type Response } from "express";
import { DecisionBody, EV, REPORTS_TO_HIDE, ReportBody, type QueueItem } from "@doodle/shared";
import { z } from "zod";
import { pool } from "./db";
import { emitTown } from "./realtime";
import { rateLimit } from "./security";

type Deps = {
  uid: (req: Request) => string;
  townFor: (townId: string, userId: string) => Promise<any>;
  h: (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;
  HttpError: new (status: number, msg: string) => Error;
  toBuilding: (r: any) => any;
  BUILDING_SELECT: string;
};

/** Private town: its owner moderates. Main Street: site admins (users.is_admin). */
export async function canModerate(t: any, userId: string): Promise<boolean> {
  if (t.visibility === "private") return t.role === "owner";
  const { rows } = await pool.query("SELECT is_admin FROM users WHERE id=$1", [userId]);
  return !!rows[0]?.is_admin;
}

export function moderationRouter({ uid, townFor, h, HttpError, toBuilding, BUILDING_SELECT }: Deps) {
  const r = express.Router();
  const uuid = (s: string) => { if (!z.string().uuid().safeParse(s).success) throw new HttpError(404, "Not found"); return s; };

  r.post("/buildings/:id/report", h(async (req, res) => {
    const userId = uid(req);
    const { reason, note } = ReportBody.parse(req.body);
    const { rows } = await pool.query("SELECT id, town_id, owner_id, status FROM buildings WHERE id=$1", [uuid(req.params.id)]);
    const b = rows[0];
    if (!b || b.status !== "live") throw new HttpError(404, "Not found");
    await townFor(b.town_id, userId);
    if (b.owner_id === userId) throw new HttpError(400, "You can't report your own building");
    if (!(await rateLimit(`report:${userId}`, 20, 24 * 3600))) throw new HttpError(429, "Too many reports today");
    const ins = await pool.query(
      `INSERT INTO reports (building_id, reporter_id, reason, note) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING 1`,
      [b.id, userId, reason, note || null]);
    if (!ins.rowCount) throw new HttpError(409, "You already reported this");
    // Auto-hide once enough different people report it; a moderator then restores or removes it.
    const n = (await pool.query("SELECT count(*)::int AS n FROM reports WHERE building_id=$1 AND status='open'", [b.id])).rows[0].n;
    let hidden = false;
    if (n >= REPORTS_TO_HIDE) {
      const u = await pool.query("UPDATE buildings SET status='hidden' WHERE id=$1 AND status='live' RETURNING 1", [b.id]);
      if (u.rowCount) { hidden = true; emitTown(b.town_id, EV.buildingRemoved, { id: b.id, onlyIfNotOwner: b.owner_id }); }
    }
    res.status(201).json({ ok: true, hidden });
  }));

  r.get("/towns/:id/moderation", h(async (req, res) => {
    const userId = uid(req);
    const t = await townFor(req.params.id, userId);
    if (!(await canModerate(t, userId))) throw new HttpError(403, "Moderators only");
    const { rows } = await pool.query(
      `${BUILDING_SELECT} WHERE b.town_id=$1 AND (b.status='hidden' OR EXISTS (SELECT 1 FROM reports p WHERE p.building_id=b.id AND p.status='open'))
       ORDER BY (b.status='hidden') DESC, b.created_at`, [t.id]);
    const reports = await pool.query(
      `SELECT building_id, reason, note, created_at FROM reports WHERE status='open' AND building_id = ANY($1::uuid[]) ORDER BY created_at`,
      [rows.map((r) => r.id)]);
    const items: QueueItem[] = rows.map((r) => {
      const rs = reports.rows.filter((p) => p.building_id === r.id);
      return { building: toBuilding(r), openReports: rs.length, reports: rs.map((p) => ({ reason: p.reason, note: p.note, createdAt: p.created_at })) };
    });
    res.json(items);
  }));

  r.post("/moderation/buildings/:id/decision", h(async (req, res) => {
    const userId = uid(req);
    const { action } = DecisionBody.parse(req.body);
    const { rows } = await pool.query("SELECT id, town_id, name, status FROM buildings WHERE id=$1", [uuid(req.params.id)]);
    const b = rows[0];
    if (!b) throw new HttpError(404, "Not found");
    const t = await townFor(b.town_id, userId);
    if (!(await canModerate(t, userId))) throw new HttpError(403, "Moderators only");
    if (action === "restore") {
      await pool.query("UPDATE reports SET status='dismissed' WHERE building_id=$1 AND status='open'", [b.id]);
      const u = await pool.query("UPDATE buildings SET status='live' WHERE id=$1 AND status='hidden' RETURNING 1", [b.id]);
      if (u.rowCount) emitTown(b.town_id, EV.buildingLive, { id: b.id });
    } else {
      await pool.query("UPDATE reports SET status='actioned' WHERE building_id=$1", [b.id]);
      await pool.query("DELETE FROM buildings WHERE id=$1", [b.id]);
      await pool.query(`INSERT INTO events (town_id, type, payload) VALUES ($1,'building_removed',$2)`,
        [b.town_id, JSON.stringify({ buildingId: b.id, summary: `${b.name ?? "A building"} was removed by the town council` })]);
      emitTown(b.town_id, EV.buildingRemoved, { id: b.id });
    }
    res.json({ ok: true });
  }));

  return r;
}
