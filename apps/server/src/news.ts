import express, { type NextFunction, type Request, type Response } from "express";
import type { Challenge, Gazette } from "@doodle/shared";
import { pool } from "./db";
import { enqueueChallenge, enqueueGazette } from "./queue";

type Deps = {
  uid: (req: Request) => string;
  townFor: (townId: string, userId: string) => Promise<any>;
  h: (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;
  HttpError: new (status: number, msg: string) => Error;
};

/** Who may print an extra edition / call a new challenge: a private town's owner; on Main Street only in dev. */
export const canPublish = (t: any) => (t.visibility === "private" ? t.role === "owner" : process.env.ALLOW_MANUAL_NEWS === "1");

export async function activeChallenge(townId: string): Promise<Challenge | null> {
  const { rows } = await pool.query(
    `SELECT id, title, prompt, ends_at FROM challenges WHERE town_id=$1 AND now() BETWEEN starts_at AND ends_at ORDER BY starts_at DESC LIMIT 1`, [townId]);
  return rows[0] ? { id: rows[0].id, title: rows[0].title, prompt: rows[0].prompt, endsAt: rows[0].ends_at } : null;
}

const toGazette = (r: any): Gazette => ({ ...r.content, date: r.date_str, createdAt: r.created_at });
const GZ = `SELECT to_char(date, 'YYYY-MM-DD') AS date_str, content, created_at FROM gazettes`;

export function newsRouter({ uid, townFor, h, HttpError }: Deps) {
  const r = express.Router();

  r.get("/towns/:id/gazette/latest", h(async (req, res) => {
    const t = await townFor(req.params.id, uid(req));
    const { rows } = await pool.query(`${GZ} WHERE town_id=$1 ORDER BY date DESC LIMIT 1`, [t.id]);
    res.json({ gazette: rows[0] ? toGazette(rows[0]) : null });
  }));

  r.get("/towns/:id/gazettes", h(async (req, res) => {
    const t = await townFor(req.params.id, uid(req));
    const { rows } = await pool.query(
      `SELECT to_char(date, 'YYYY-MM-DD') AS date, content->>'headline' AS headline FROM gazettes WHERE town_id=$1 ORDER BY date DESC LIMIT 60`, [t.id]);
    res.json(rows);
  }));

  r.get("/towns/:id/gazette/:date", h(async (req, res) => {
    const t = await townFor(req.params.id, uid(req));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.date)) throw new HttpError(400, "Bad date");
    const { rows } = await pool.query(`${GZ} WHERE town_id=$1 AND date=$2`, [t.id, req.params.date]);
    if (!rows[0]) throw new HttpError(404, "No edition that day");
    res.json({ gazette: toGazette(rows[0]) });
  }));

  r.post("/towns/:id/gazette/print", h(async (req, res) => {
    const t = await townFor(req.params.id, uid(req));
    if (!canPublish(t)) throw new HttpError(403, "Only the town owner can stop the presses");
    await enqueueGazette(t.id);
    res.status(202).json({ queued: true });
  }));

  r.post("/towns/:id/challenge/new", h(async (req, res) => {
    const t = await townFor(req.params.id, uid(req));
    if (!canPublish(t)) throw new HttpError(403, "Only the town owner can call a new challenge");
    await enqueueChallenge(t.id, true);
    res.status(202).json({ queued: true });
  }));

  return r;
}
