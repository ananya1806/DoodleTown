"use client";
import { useEffect, useRef } from "react";
import { io, type Socket } from "socket.io-client";
import { EV } from "@doodle/shared";

type Handlers = Record<string, (payload: any) => void>;

/** Joins the town's room and forwards server events to `handlers` (latest version always used). */
export function useTownSocket(townId: string | null, handlers: Handlers) {
  const ref = useRef(handlers);
  ref.current = handlers;
  const sock = useRef<Socket | null>(null);

  useEffect(() => {
    if (!townId) return;
    const url = process.env.NEXT_PUBLIC_SOCKET_URL ?? `${location.protocol}//${location.hostname}:4000`;
    const s = io(url, { withCredentials: true, transports: ["websocket"] });
    sock.current = s;
    const join = () => s.emit(EV.townJoin, { townId }, (r: { ok: boolean }) => r?.ok && ref.current["joined"]?.(null));
    s.on("connect", join); // also re-joins after reconnects
    for (const ev of Object.values(EV)) s.on(ev, (p) => ref.current[ev]?.(p));
    return () => { s.disconnect(); sock.current = null; };
  }, [townId]);

  return { sendCursor: (x: number, y: number) => sock.current?.connected && sock.current.emit(EV.cursorMove, { x, y }) };
}
