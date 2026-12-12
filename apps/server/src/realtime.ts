import type http from "node:http";
import cookieParser from "cookie-parser";
import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { z } from "zod";
import { EV } from "@doodle/shared";
import { pool } from "./db";
import { IORedis } from "./redis";

export let io: Server;
export const emitTown = (townId: string, ev: string, payload: unknown) => io.to(`town:${townId}`).emit(ev, payload);

const JoinBody = z.object({ townId: z.string().uuid() });
const CursorBody = z.object({ x: z.number().finite(), y: z.number().finite() });

export function initRealtime(server: http.Server, secret: string, canAccess: (townId: string, userId: string) => Promise<boolean>) {
  io = new Server(server, {
    cors: { origin: process.env.WEB_ORIGIN ?? "http://localhost:3000", credentials: true },
    maxHttpBufferSize: 2_000, // tiny messages only
  });
  io.adapter(createAdapter(IORedis.duplicate(), IORedis.duplicate()));

  // Authenticate the handshake with the same signed cookie as REST.
  io.use(async (socket, next) => {
    try {
      const part = (socket.handshake.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith("dt_uid="));
      const id = part && cookieParser.signedCookie(decodeURIComponent(part.slice(7)), secret);
      if (!id) return next(new Error("unauthorized"));
      const { rows } = await pool.query("SELECT display_name FROM users WHERE id=$1", [id]);
      if (!rows[0]) return next(new Error("unauthorized"));
      socket.data.userId = id; socket.data.name = rows[0].display_name;
      next();
    } catch { next(new Error("unauthorized")); }
  });

  io.on("connection", (socket) => {
    const userId: string = socket.data.userId;
    socket.join(`user:${userId}`); // private channel (e.g. rejection notices)
    let lastCursor = 0;

    socket.on(EV.townJoin, async (payload, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      const p = JoinBody.safeParse(payload);
      if (!p.success) return reply({ ok: false });
      // Membership check BEFORE joining the room: private towns never leak events.
      if (!(await canAccess(p.data.townId, userId).catch(() => false))) return reply({ ok: false });
      if (socket.data.townId) {
        socket.leave(`town:${socket.data.townId}`);
        socket.to(`town:${socket.data.townId}`).emit(EV.cursorLeave, { userId });
      }
      socket.data.townId = p.data.townId;
      socket.join(`town:${p.data.townId}`);
      reply({ ok: true });
    });

    socket.on(EV.cursorMove, (payload) => {
      const now = Date.now();
      if (now - lastCursor < 100 || !socket.data.townId) return; // max 10 updates/sec
      const p = CursorBody.safeParse(payload);
      if (!p.success) return;
      lastCursor = now;
      socket.to(`town:${socket.data.townId}`).volatile.emit(EV.cursorUpdate, { userId, name: socket.data.name, ...p.data });
    });

    socket.on("disconnecting", () => {
      if (socket.data.townId) socket.to(`town:${socket.data.townId}`).emit(EV.cursorLeave, { userId });
    });
  });
}
