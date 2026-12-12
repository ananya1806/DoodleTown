"use client";
// Lets Pixi run without eval/new Function, so the page works under a strict production CSP (no 'unsafe-eval').
import "pixi.js/unsafe-eval";
import { Application, Assets, Container, Graphics, Sprite, Text, type Texture } from "pixi.js";
import { useEffect, useRef, useState } from "react";
import { CELL_SIZE, creaturePosition, type Building, type Creature, type CursorUpdate, type Hold, type Town } from "@doodle/shared";

const colorOf = (id: string) => { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return `hsl(${h % 360} 70% 45%)`; };

type Props = {
  town: Town; buildings: Building[]; holds: Hold[]; cursors: CursorUpdate[]; myId: string;
  onCursor: (x: number, y: number) => void;
  onView?: (cx: number, cy: number, halfWidthPlots: number) => void;
  playing?: string[];
  creatures?: Creature[];
  onCreature?: (c: Creature) => void;
  onEmptyCell: (x: number, y: number) => void; onBuilding: (b: Building) => void;
};

export default function TownMap({ town, buildings, holds, cursors, myId, onCursor, onView, playing = [], creatures = [], onCreature, onEmptyCell, onBuilding }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const world = useRef<Container | null>(null);
  const layer = useRef<Container | null>(null);
  const overlay = useRef<Container | null>(null);
  const critterLayer = useRef<Container | null>(null);
  // Live creature sprites, moved every frame along their shared deterministic path.
  const critters = useRef<{ c: Creature; s: Sprite; h: number }[]>([]);
  const [ready, setReady] = useState(false);
  // Latest props for event handlers registered once.
  const latest = useRef({ buildings, holds, myId, onEmptyCell, onBuilding, onCursor, onView, onCreature });
  latest.current = { buildings, holds, myId, onEmptyCell, onBuilding, onCursor, onView, onCreature };

  useEffect(() => {
    let destroyed = false, initDone = false;
    const app = new Application();
    const cleanups: (() => void)[] = [];

    (async () => {
      await app.init({ resizeTo: host.current!, background: "#efe6cf", antialias: true });
      initDone = true;
      if (destroyed) { app.destroy(true, { children: true }); return; }
      host.current!.appendChild(app.canvas);

      const w = new Container();
      const W = town.gridW * CELL_SIZE, H = town.gridH * CELL_SIZE;
      const bg = new Graphics().rect(0, 0, W, H).fill("#fffaf0");
      const grid = new Graphics();
      for (let i = 0; i <= town.gridW; i++) grid.moveTo(i * CELL_SIZE, 0).lineTo(i * CELL_SIZE, H);
      for (let j = 0; j <= town.gridH; j++) grid.moveTo(0, j * CELL_SIZE).lineTo(W, j * CELL_SIZE);
      grid.stroke({ width: 2, color: 0xe4d8bd });
      const border = new Graphics().rect(0, 0, W, H).stroke({ width: 6, color: 0x2b2118 });
      const hover = new Graphics();
      const bl = new Container();
      const ov = new Container();
      const cl = new Container();
      w.addChild(bg, grid, bl, cl, ov, hover, border);
      critterLayer.current = cl;
      app.ticker.add(() => {
        const t = Date.now();
        for (const k of critters.current) {
          const p = creaturePosition(k.c.id, k.c.homeX!, k.c.homeY!, t, town.gridW, town.gridH);
          k.s.position.set(p.x * CELL_SIZE, p.y * CELL_SIZE + Math.abs(Math.sin(t / 180)) * -4); // a little hop
          k.s.scale.x = Math.abs(k.s.scale.x) * p.facing;
        }
      });
      app.stage.addChild(w);
      world.current = w; layer.current = bl; overlay.current = ov;

      const scale0 = Math.min(1, app.screen.width / (CELL_SIZE * Math.min(town.gridW, 8)));
      w.scale.set(scale0);
      w.position.set((app.screen.width - W * scale0) / 2, (app.screen.height - H * scale0) / 2);

      const el = app.canvas;
      // Tell the soundscape where the camera is (center of the screen, in plot units).
      const emitView = () => latest.current.onView?.(
        (app.screen.width / 2 - w.x) / w.scale.x / CELL_SIZE, (app.screen.height / 2 - w.y) / w.scale.y / CELL_SIZE,
        app.screen.width / 2 / w.scale.x / CELL_SIZE);
      emitView();
      const cellAt = (cx: number, cy: number) => {
        const r = el.getBoundingClientRect();
        const wx = (cx - r.left - w.x) / w.scale.x, wy = (cy - r.top - w.y) / w.scale.y;
        const x = Math.floor(wx / CELL_SIZE), y = Math.floor(wy / CELL_SIZE);
        return x >= 0 && y >= 0 && x < town.gridW && y < town.gridH ? { x, y } : null;
      };

      let drag: { sx: number; sy: number; wx: number; wy: number; moved: boolean } | null = null;
      const down = (e: PointerEvent) => { drag = { sx: e.clientX, sy: e.clientY, wx: w.x, wy: w.y, moved: false }; el.setPointerCapture(e.pointerId); };
      const move = (e: PointerEvent) => {
        if (drag) {
          const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
          if (Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
          if (drag.moved) { w.x = drag.wx + dx; w.y = drag.wy + dy; emitView(); }
        }
        const r = el.getBoundingClientRect();
        latest.current.onCursor((e.clientX - r.left - w.x) / w.scale.x / CELL_SIZE, (e.clientY - r.top - w.y) / w.scale.y / CELL_SIZE);
        const c = cellAt(e.clientX, e.clientY);
        hover.clear();
        if (c) hover.rect(c.x * CELL_SIZE, c.y * CELL_SIZE, CELL_SIZE, CELL_SIZE).stroke({ width: 4, color: 0xd9622b });
      };
      const up = (e: PointerEvent) => {
        const d = drag; drag = null;
        if (!d || d.moved) return;
        const c = cellAt(e.clientX, e.clientY);
        if (!c) return;
        // Creatures are on top: check them first.
        const r = el.getBoundingClientRect();
        const wx = (e.clientX - r.left - w.x) / w.scale.x, wy = (e.clientY - r.top - w.y) / w.scale.y;
        const hit = critters.current.find((k) => Math.abs(wx - k.s.x) < Math.abs(k.s.width) / 2 && wy <= k.s.y && wy >= k.s.y - k.h);
        if (hit) { latest.current.onCreature?.(hit.c); return; }
        const b = latest.current.buildings.find((b) => b.x === c.x && b.y === c.y);
        if (b) latest.current.onBuilding(b);
        else if (!latest.current.holds.some((h) => h.x === c.x && h.y === c.y && h.userId !== latest.current.myId)) latest.current.onEmptyCell(c.x, c.y);
      };
      const wheel = (e: WheelEvent) => {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        const px = e.clientX - r.left, py = e.clientY - r.top;
        const f = Math.exp(-e.deltaY * 0.001);
        const s = Math.min(3, Math.max(0.08, w.scale.x * f));
        const k = s / w.scale.x;
        w.x = px - (px - w.x) * k; w.y = py - (py - w.y) * k;
        w.scale.set(s);
        emitView();
      };
      el.addEventListener("pointerdown", down); el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up); el.addEventListener("wheel", wheel, { passive: false });
      cleanups.push(() => { el.removeEventListener("pointerdown", down); el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up); el.removeEventListener("wheel", wheel); });
      setReady(true);
    })();

    return () => {
      destroyed = true; cleanups.forEach((f) => f()); setReady(false);
      world.current = null; layer.current = null; overlay.current = null; critterLayer.current = null; critters.current = [];
      if (initDone) app.destroy(true, { children: true });
    };
  }, [town.id, town.gridW, town.gridH]);

  // Rebuild building sprites whenever the list changes.
  useEffect(() => {
    if (!ready || !layer.current) return;
    let stale = false;
    const bl = layer.current;
    (async () => {
      const visible = buildings.filter((b) => b.status !== "rejected");
      const textures = await Promise.all(visible.map((b) => Assets.load<Texture>({ src: b.imageUrl, parser: "loadTextures" }).catch(() => null)));
      if (stale || layer.current !== bl) return;
      bl.removeChildren().forEach((c) => c.destroy({ children: true }));
      visible.forEach((b, i) => {
        const tex = textures[i];
        const pad = 10, box = CELL_SIZE - pad * 2 - 16;
        if (tex) {
          const s = new Sprite(tex);
          const k = box / Math.max(tex.width, tex.height);
          s.scale.set(k);
          s.position.set(b.x * CELL_SIZE + pad + (box - tex.width * k) / 2, b.y * CELL_SIZE + pad);
          if (b.status === "analyzing") s.alpha = 0.45;
          bl.addChild(s);
        }
        const label = new Text({ text: b.status === "analyzing" ? "moving in…" : b.name ?? "", style: { fontSize: 13, fill: 0x2b2118, fontFamily: "Trebuchet MS" } });
        label.anchor.set(0.5, 0);
        label.position.set(b.x * CELL_SIZE + CELL_SIZE / 2, b.y * CELL_SIZE + CELL_SIZE - 20);
        while (label.width > CELL_SIZE - 8 && label.scale.x > 0.4) label.scale.set(label.scale.x * 0.9);
        bl.addChild(label);
      });
    })();
    return () => { stale = true; };
  }, [buildings, ready]);

  // (Re)build creature sprites when the list changes; the ticker moves them.
  useEffect(() => {
    if (!ready || !critterLayer.current) return;
    let stale = false;
    const cl = critterLayer.current;
    const live = creatures.filter((c) => c.status === "live" && c.homeX !== null && c.homeY !== null);
    (async () => {
      const tex = await Promise.all(live.map((c) => Assets.load<Texture>({ src: c.imageUrl, parser: "loadTextures" }).catch(() => null)));
      if (stale || critterLayer.current !== cl) return;
      cl.removeChildren().forEach((x) => x.destroy());
      critters.current = [];
      live.forEach((c, i) => {
        if (!tex[i]) return;
        const s = new Sprite(tex[i]!);
        const k = (CELL_SIZE * 0.95) / tex[i]!.height; // a bit under one plot tall
        s.scale.set(k); s.anchor.set(0.5, 1);
        cl.addChild(s);
        critters.current.push({ c, s, h: tex[i]!.height * k });
      });
    })();
    return () => { stale = true; };
  }, [creatures, ready]);

  // Held plots + other players' cursors.
  useEffect(() => {
    const ov = overlay.current;
    if (!ready || !ov) return;
    ov.removeChildren().forEach((c) => c.destroy({ children: true }));
    for (const h of holds) {
      if (h.userId === myId) continue;
      const g = new Graphics().rect(h.x * CELL_SIZE, h.y * CELL_SIZE, CELL_SIZE, CELL_SIZE).fill({ color: 0xd9622b, alpha: 0.18 });
      const t = new Text({ text: `✏️ ${h.userName}`, style: { fontSize: 13, fill: 0x2b2118, fontFamily: "Trebuchet MS" } });
      t.anchor.set(0.5); t.position.set(h.x * CELL_SIZE + CELL_SIZE / 2, h.y * CELL_SIZE + CELL_SIZE / 2);
      ov.addChild(g, t);
    }
    for (const c of cursors) {
      const col = colorOf(c.userId);
      const dot = new Graphics().circle(0, 0, 9).fill(col).stroke({ width: 2, color: 0xffffff });
      const label = new Text({ text: c.name, style: { fontSize: 14, fill: col, fontFamily: "Trebuchet MS", fontWeight: "bold" } });
      label.position.set(12, 4);
      const cur = new Container(); cur.addChild(dot, label);
      cur.position.set(c.x * CELL_SIZE, c.y * CELL_SIZE);
      ov.addChild(cur);
    }
    // ♪ over the buildings you can hear right now.
    for (const id of playing) {
      const b = buildings.find((x) => x.id === id);
      if (!b) continue;
      const note = new Text({ text: "♪", style: { fontSize: 22, fill: 0xd9622b, fontWeight: "bold" } });
      note.position.set(b.x * CELL_SIZE + CELL_SIZE - 24, b.y * CELL_SIZE + 2);
      ov.addChild(note);
    }
  }, [holds, cursors, myId, ready, playing, buildings]);

  return <div ref={host} />;
}
