"use client";
import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { EV, PART_H, PART_W, type Creature, type CreatureRoom } from "@doodle/shared";
import { api, ApiError } from "@/lib/api";
import { useTownSocket } from "@/lib/useTownSocket";
import DrawPad from "@/components/DrawPad";

const ICON = { head: "🙂", body: "👕", legs: "🦵" } as const;

export default function CreatureLab({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [rooms, setRooms] = useState<CreatureRoom[]>([]);
  const [creatures, setCreatures] = useState<Creature[]>([]);
  const [townName, setTownName] = useState("");
  const [drawing, setDrawing] = useState<CreatureRoom | null>(null); // the room whose part I'm drawing
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try {
      const [rs, t] = await Promise.all([api.creatureRooms(id), api.town(id)]);
      setRooms(rs); setCreatures(t.creatures); setTownName(t.town.name);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) router.replace("/"); else setErr((e as Error).message);
    }
  }, [id, router]);
  useEffect(() => { load(); }, [load]);
  useTownSocket(id, { [EV.creatureRoom]: load, [EV.creatureLive]: load, [EV.creatureRemoved]: load });
  // Poll gently while a creature is being catalogued (in case a socket event is missed).
  useEffect(() => {
    if (!creatures.some((c) => c.status === "analyzing")) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [creatures, load]);

  const act = (fn: () => Promise<unknown>) => async () => { setErr(""); try { await fn(); await load(); } catch (e) { setErr((e as Error).message); } };
  const start = (mode: "party" | "solo") => act(async () => setDrawing(await api.claim((await api.createRoom(id, mode)).id)));
  const claim = (r: CreatureRoom) => act(async () => setDrawing(await api.claim(r.id)));

  const open = rooms.filter((r) => r.status === "drawing");
  return (
    <div className="page" style={{ maxWidth: 860 }}>
      <Link href={`/town/${id}`}>← Back to {townName || "town"}</Link>
      <h1>🐾 Creature lab</h1>
      <p>Three artists, one creature. Each of you draws one part (head, then body, then legs) and only sees the very
        bottom of the part above. When the legs are done, the creature is stitched together, revealed, and set loose in town.</p>
      <div className="row">
        <button className="primary" onClick={start("party")}>Start a creature with friends</button>
        <button onClick={start("solo")}>Draw all three parts myself</button>
      </div>
      {err && <p className="error">{err}</p>}

      <h2>Creatures in progress</h2>
      {!open.length && <p className="muted">None right now. Start one!</p>}
      {open.map((r) => {
        const next = r.slots.find((s) => s.state !== "done");
        const iDrew = r.slots.some((s) => s.mine && s.state === "done");
        const someoneDrawing = r.slots.some((s) => s.state === "drawing" && !s.mine);
        const canJoin = !r.myTurn && !someoneDrawing && (r.mode === "solo" ? r.slots.some((s) => s.mine) || r.slots.every((s) => s.state === "open") : !iDrew);
        return (
          <div className="card" key={r.id}>
            <div className="row"><b>{r.mode === "solo" ? "Solo creature" : "Party creature"}</b><span className="spacer" />
              {r.myTurn ? <button className="primary" onClick={claim(r)}>Keep drawing the {r.myTurn}</button>
                : canJoin && next ? <button className="primary" onClick={claim(r)}>Draw the {next.part}</button>
                : <span className="muted">{someoneDrawing ? "someone's drawing…" : iDrew ? "waiting for friends" : ""}</span>}
            </div>
            <div className="slots">
              {r.slots.map((s) => (
                <div key={s.part} className={`slot ${s.state}`}>
                  {ICON[s.part]} <b>{s.part}</b><br />
                  {s.state === "done" ? `✓ ${s.by}${s.mine ? " (you)" : ""}` : s.state === "drawing" ? `✏️ ${s.by}${s.mine ? " (you)" : ""}` : "open"}
                </div>
              ))}
            </div>
            {r.mode === "party" && <p className="muted" style={{ margin: 0 }}>Share this page with friends in {townName} so they can draw the other parts.</p>}
          </div>
        );
      })}

      <h2>📖 The Encyclopedia Doodlannica</h2>
      {!creatures.length && <p className="muted">No creatures yet.</p>}
      {[...creatures].reverse().map((c) => (
        <div className="card reveal" key={c.id}>
          <img src={c.imageUrl} alt={c.name ?? "a new creature"} />
          <div className="encyclopedia">
            {c.status === "analyzing" && <p>🔍 Scientists are cataloguing this creature…</p>}
            {c.status === "rejected" && <p className="error">Not released: {c.rejectReason}</p>}
            {c.entry && (
              <>
                <h2>The {c.entry.name}</h2>
                <div className="species">{c.entry.species}</div>
                <p>{c.entry.entry}</p>
                <p><b>Habitat:</b> {c.entry.habitat}<br /><b>Diet:</b> {c.entry.diet}<br /><b>Temperament:</b> {c.entry.temperament}</p>
              </>
            )}
            <p className="muted">Drawn by {c.makers.join(", ")}</p>
          </div>
        </div>
      ))}

      {drawing?.myTurn && (
        <DrawPad
          width={PART_W} height={PART_H} transparent
          title={`Draw the ${drawing.myTurn} ${ICON[drawing.myTurn]}`}
          guide={drawing.guide}
          guideLabel={`↑ the bottom of the ${drawing.myTurn === "body" ? "head" : "body"} (that's all you get to see!) Connect your lines to it.`}
          note={drawing.myTurn === "legs" ? "Last part! When you're done, the creature is revealed." : `Keep your lines reaching the bottom edge: the next artist only sees the last ${40}px.`}
          submitLabel={drawing.myTurn === "legs" ? "Reveal the creature!" : `Done with the ${drawing.myTurn}`}
          onClose={() => { api.releaseClaim(drawing.id).catch(() => {}); setDrawing(null); load(); }}
          onSubmit={async (image) => {
            const r = await api.submitPart(drawing.id, image);
            // Solo: go straight on to the next part.
            if (r.mode === "solo" && r.status === "drawing") setDrawing(await api.claim(r.id)); else setDrawing(null);
            await load();
          }}
        />
      )}
    </div>
  );
}
