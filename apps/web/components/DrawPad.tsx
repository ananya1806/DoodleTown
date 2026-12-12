"use client";
import { getStroke } from "perfect-freehand";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Stroke } from "@doodle/shared";

const PALETTE = ["#2b2118", "#d9622b", "#e8b923", "#4f9d4f", "#3b82c4", "#8e5bb5", "#d94f7a", "#8a5a33", "#ffffff"];
const BRUSHES = [{ label: "Fine", size: 6 }, { label: "Medium", size: 14 }, { label: "Fat", size: 32 }];

function outlineToPath(points: number[][]): Path2D {
  const p = new Path2D();
  if (!points.length) return p;
  p.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i], [x1, y1] = points[(i + 1) % points.length];
    p.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  p.closePath();
  return p;
}

export type DrawPadProps = {
  width?: number; height?: number;
  title: string; note?: string; submitLabel: string; busyLabel?: string;
  /** Strip of the part above (Exquisite Corpse): shown right above the canvas so lines can continue across. */
  guide?: string | null; guideLabel?: string;
  /** Export without the paper background (creatures walk over the map). */
  transparent?: boolean;
  onSubmit: (image: string, strokes: Stroke[]) => Promise<void>;
  onClose: () => void;
};

export default function DrawPad({ width = 512, height = 512, title, note, submitLabel, busyLabel = "Saving…", guide, guideLabel, transparent, onSubmit, onClose }: DrawPadProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const current = useRef<Stroke | null>(null);
  const [color, setColor] = useState(PALETTE[0]);
  const [brush, setBrush] = useState(BRUSHES[1].size);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [count, setCount] = useState(0);

  const paint = useCallback((ctx: CanvasRenderingContext2D, withPaper: boolean, live: boolean) => {
    ctx.clearRect(0, 0, width, height);
    if (withPaper) { ctx.fillStyle = "#fffaf0"; ctx.fillRect(0, 0, width, height); }
    for (const s of [...strokes.current, ...(live && current.current ? [current.current] : [])]) {
      const outline = getStroke(s.points.map(([x, y, p]) => [x, y, p]), { size: s.size, thinning: 0.5, smoothing: 0.5, streamline: 0.5 });
      ctx.fillStyle = s.color;
      ctx.fill(outlineToPath(outline));
    }
  }, [width, height]);
  const redraw = useCallback(() => paint(ref.current!.getContext("2d")!, true, true), [paint]);
  useEffect(redraw, [redraw]);

  const pos = (e: React.PointerEvent): [number, number, number] => {
    const r = ref.current!.getBoundingClientRect();
    return [(e.clientX - r.left) * (width / r.width), (e.clientY - r.top) * (height / r.height), e.pressure || 0.5];
  };
  const down = (e: React.PointerEvent) => {
    ref.current!.setPointerCapture(e.pointerId);
    current.current = { color, size: brush, points: [pos(e)] };
    redraw();
  };
  const move = (e: React.PointerEvent) => {
    if (!current.current || current.current.points.length >= 5000) return;
    current.current.points.push(pos(e));
    redraw();
  };
  const up = () => {
    if (!current.current) return;
    strokes.current.push(current.current);
    current.current = null;
    setCount(strokes.current.length);
    redraw();
  };

  const exportPng = () => {
    if (!transparent) return ref.current!.toDataURL("image/png");
    const off = document.createElement("canvas");
    off.width = width; off.height = height;
    paint(off.getContext("2d")!, false, false);
    return off.toDataURL("image/png");
  };

  const submit = async () => {
    setBusy(true); setErr("");
    try { await onSubmit(exportPng(), strokes.current); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <div className="overlay">
      <div className="modal">
        <div className="row"><b>{title}</b><span className="spacer" />
          <button onClick={onClose}>Cancel</button></div>
        {guide && (
          <div className="guide">
            <img src={guide} alt="the bottom edge of the part above" />
            <span className="muted">{guideLabel ?? "↑ the bottom of the part above: connect your lines to it"}</span>
          </div>
        )}
        <canvas ref={ref} width={width} height={height} style={{ aspectRatio: `${width} / ${height}`, marginTop: guide ? 0 : undefined }}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
        <div className="row">
          {PALETTE.map((c) => (
            <button key={c} className={`swatch ${c === color ? "on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={c} />
          ))}
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          {BRUSHES.map((b) => (
            <button key={b.label} onClick={() => setBrush(b.size)} style={{ fontWeight: b.size === brush ? 700 : 400 }}>{b.label}</button>
          ))}
          <button disabled={!count} onClick={() => { strokes.current.pop(); setCount(strokes.current.length); redraw(); }}>Undo</button>
          <button disabled={!count} onClick={() => { strokes.current = []; setCount(0); redraw(); }}>Clear</button>
          <span className="spacer" />
          <button className="primary" disabled={!count || busy} onClick={submit}>{busy ? busyLabel : submitLabel}</button>
        </div>
        {err && <p className="error">{err}</p>}
        {note && <p className="muted">{note}</p>}
      </div>
    </div>
  );
}
