"use client";
import Link from "next/link";
import { use, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { EV, type Building, type Challenge, type Creature, type CursorUpdate, type Hold, type Town } from "@doodle/shared";
import { api, ApiError } from "@/lib/api";
import TownMap from "@/components/TownMap";
import DrawModal from "@/components/DrawModal";
import ChatPanel from "@/components/ChatPanel";
import ReportButton from "@/components/ReportButton";
import { useTownSocket } from "@/lib/useTownSocket";
import { Soundscape } from "@/lib/soundscape";

export default function TownPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [town, setTown] = useState<Town | null>(null);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [drawAt, setDrawAt] = useState<{ x: number; y: number } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [holds, setHolds] = useState<Hold[]>([]);
  const [cursors, setCursors] = useState<Record<string, CursorUpdate & { at: number }>>({});
  const [myId, setMyId] = useState("");
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [canPublish, setCanPublish] = useState(false);
  const [canModerate, setCanModerate] = useState(false);
  const [creatures, setCreatures] = useState<Creature[]>([]);
  const [critter, setCritter] = useState<Creature | null>(null);
  const [toast, setToast] = useState<{ headline: string; date: string } | null>(null);
  const sound = useRef<Soundscape | null>(null);
  sound.current ??= new Soundscape();
  const [soundOn, setSoundOn] = useState(false);
  const [playing, setPlaying] = useState<string[]>([]);
  useEffect(() => { const s = sound.current!; s.onChange = setPlaying; return () => s.disable(); }, []);
  const upsert = (b: Building) => setBuildings((bs) => [...bs.filter((x) => x.id !== b.id), b]);

  const refresh = useCallback(async () => {
    try { const d = await api.town(id); setTown(d.town); setBuildings(d.buildings); setHolds(d.holds); setChallenge(d.challenge); setCanPublish(d.canPublish); setCanModerate(d.canModerate); setCreatures(d.creatures); }
    catch (e) {
      if (e instanceof ApiError && e.status === 401) router.replace("/");
      else setMsg((e as Error).message);
    }
  }, [id, router]);

  useEffect(() => { refresh(); api.me().then((u) => setMyId(u.id)).catch(() => {}); }, [refresh]);

  const { sendCursor } = useTownSocket(town ? id : null, {
    joined: refresh, // resync after (re)connect so nothing is missed
    [EV.plotHeld]: (h: Hold) => setHolds((hs) => [...hs.filter((x) => !(x.x === h.x && x.y === h.y)), h]),
    [EV.plotReleased]: (p: { x: number; y: number }) => setHolds((hs) => hs.filter((x) => !(x.x === p.x && x.y === p.y))),
    [EV.buildingAnalyzing]: upsert,
    [EV.buildingLive]: (p: { id: string }) => api.building(p.id).then(upsert).catch(() => {}),
    [EV.buildingRejected]: (p: { id: string; reason: string }) => {
      setMsg(`Your drawing was not allowed: ${p.reason}`);
      api.building(p.id).then(upsert).catch(() => {});
    },
    [EV.buildingRemoved]: (p: { id: string; onlyIfNotOwner?: string }) => {
      if (p.onlyIfNotOwner && p.onlyIfNotOwner === myId) return; // owner keeps the rejected card
      setBuildings((bs) => bs.filter((b) => b.id !== p.id));
    },
    [EV.creatureLive]: () => refresh(),
    [EV.creatureRemoved]: (p: { id: string }) => setCreatures((cs) => cs.filter((c) => c.id !== p.id)),
    [EV.gazetteNew]: (p: { headline: string; date: string }) => setToast(p),
    [EV.challengeNew]: (c: Challenge) => setChallenge(c),
    [EV.cursorUpdate]: (c: CursorUpdate) => setCursors((cs) => ({ ...cs, [c.userId]: { ...c, at: Date.now() } })),
    [EV.cursorLeave]: (p: { userId: string }) => setCursors((cs) => { const { [p.userId]: _, ...rest } = cs; return rest; }),
  });

  useEffect(() => { sound.current!.setBuildings(buildings); }, [buildings]);
  const toggleSound = async () => {
    if (soundOn) { sound.current!.disable(); setSoundOn(false); }
    else { await sound.current!.enable(); setSoundOn(true); }
  };

  // Drop stale cursors and expired holds.
  useEffect(() => {
    const t = setInterval(() => {
      const now = Date.now();
      setCursors((cs) => Object.fromEntries(Object.entries(cs).filter(([, c]) => now - c.at < 10_000)));
      setHolds((hs) => hs.filter((h) => new Date(h.expiresAt).getTime() > now));
    }, 3000);
    return () => clearInterval(t);
  }, []);
  // Poll while any drawing is still being read by the AI.
  const anyAnalyzing = buildings.some((b) => b.status === "analyzing");
  useEffect(() => {
    if (!anyAnalyzing) return;
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [anyAnalyzing, refresh]);

  const onEmptyCell = async (x: number, y: number) => {
    setMsg("");
    try { await api.hold(id, x, y); setDrawAt({ x, y }); } catch (e) { setMsg((e as Error).message); }
  };

  const selected = buildings.find((b) => b.id === selectedId) ?? null;
  if (!town) return <div className="page muted">{msg || "Loading…"}</div>;

  return (
    <>
      <div className="topbar">
        <Link href="/">← Towns</Link>
        <b>{town.name}</b>
        <span className="muted">Click an empty plot to draw · click a building to meet its resident · drag to pan, scroll to zoom</span>
        <Link href={`/town/${id}/gazette`}>📰 Gazette</Link>
        <Link href={`/town/${id}/creatures`}>🐾 Creature lab</Link>
        {canModerate && <Link href={`/town/${id}/moderation`}>🛡️ Review queue</Link>}
        <button className="tiny" onClick={toggleSound} title={playing.map((pid) => buildings.find((b) => b.id === pid)?.name).filter(Boolean).join(", ")}>
          {soundOn ? `🔊 Sound on · ${playing.length} playing` : "🔇 Sound off"}
        </button>
        <span className="spacer" />
        {town.inviteCode && (
          <button onClick={() => navigator.clipboard.writeText(`${location.origin}/join/${town.inviteCode}`)}>Copy invite link</button>
        )}
        {msg && <span className="error">{msg}</span>}
      </div>
      {challenge && (
        <div className="mayor">
          🏛️ <b>The Mayor says: {challenge.title}</b> <span>{challenge.prompt}</span>
          <span className="muted"> · ends {new Date(challenge.endsAt).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</span>
          {canPublish && <button className="tiny" onClick={() => api.newChallenge(id).catch((e) => setMsg(e.message))}>New challenge</button>}
        </div>
      )}
      {toast && (
        <div className="toast card">
          📰 <b>New edition out!</b> “{toast.headline}”
          <div className="row" style={{ marginTop: 6 }}>
            <Link href={`/town/${id}/gazette`}>Read it</Link><span className="spacer" />
            <button className="tiny" onClick={() => setToast(null)}>Later</button>
          </div>
        </div>
      )}
      <div className="mapwrap">
        <TownMap town={town} buildings={buildings} holds={holds} cursors={Object.values(cursors)} myId={myId} onCursor={sendCursor} playing={playing} onView={(cx, cy, hw) => sound.current!.setView(cx, cy, hw)} onEmptyCell={onEmptyCell} onBuilding={(b) => { setCritter(null); setSelectedId(b.id); }} creatures={creatures} onCreature={(c) => { setSelectedId(null); setCritter(c); }} />
      </div>
      {selected && (
        <div className="card resident">
          <div className="row"><b>{selected.name ?? "Under construction…"}</b><span className="spacer" />
            <button onClick={() => setSelectedId(null)}>✕</button></div>
          <img src={selected.imageUrl} alt={selected.name ?? "building"} />
          {selected.sound && selected.status === "live" && (
            <p className="muted" style={{ margin: "6px 0" }}>
              <button className="tiny" style={{ marginLeft: 0 }} onClick={() => sound.current!.playOnce(selected.sound!)}>🎵 Play its tune</button>{" "}
              {selected.sound.instrument} · {selected.sound.mode === "minor" ? "jagged → minor" : "smooth → major"} · {selected.sound.octave === 5 ? "tall → high" : selected.sound.octave === 3 ? "wide → low" : "mid"}
            </p>
          )}
          {selected.challenge && <p className="badge">🏅 Answered the mayor’s call: “{selected.challenge}”</p>}
          {(selected.ownerId === myId || town.role === "owner") && (
            <button onClick={() => api.remove(selected.id).then(() => { setBuildings((bs) => bs.filter((b) => b.id !== selected.id)); setSelectedId(null); }).catch((e) => setMsg(e.message))}>Remove building</button>
          )}
          {selected.status === "analyzing" && <p className="muted">Someone is moving in… 🧳</p>}
          {selected.status === "rejected" && <p className="error">Not allowed: {selected.rejectReason}</p>}
          {selected.status === "hidden" && <p className="error">Hidden after several reports. A moderator will review it.</p>}
          {selected.status === "live" && selected.ownerId !== myId && myId && <ReportButton buildingId={selected.id} />}
          {selected.resident && (
            <>
              <p><b>{selected.resident.name}</b> lives here.</p>
              <div>{selected.resident.personality.map((p) => <span className="chip" key={p}>{p}</span>)}</div>
              <p className="muted">Quirk: {selected.resident.quirk}</p>
              {selected.status === "live" && <ChatPanel resident={selected.resident} />}
            </>
          )}
        </div>
      )}
      {critter?.entry && (
        <div className="card resident encyclopedia">
          <div className="row"><b>The {critter.entry.name}</b><span className="spacer" />
            <button onClick={() => setCritter(null)}>✕</button></div>
          <div className="species">{critter.entry.species}</div>
          <img src={critter.imageUrl} alt={critter.entry.name} />
          <p>{critter.entry.entry}</p>
          <p><b>Habitat:</b> {critter.entry.habitat}<br /><b>Diet:</b> {critter.entry.diet}<br /><b>Temperament:</b> {critter.entry.temperament}</p>
          <p className="muted">Drawn by {critter.makers.join(", ")}</p>
          {canModerate && <button className="tiny" style={{ marginLeft: 0 }} onClick={() => api.removeCreature(critter.id).then(() => { setCreatures((cs) => cs.filter((c) => c.id !== critter.id)); setCritter(null); }).catch((e) => setMsg(e.message))}>Send it away</button>}
        </div>
      )}
      {drawAt && (
        <DrawModal
          townId={id} cell={drawAt}
          onClose={() => { api.release(id, drawAt.x, drawAt.y).catch(() => {}); setDrawAt(null); }}
          onPlaced={(b) => { setDrawAt(null); setBuildings((bs) => [...bs, b]); setSelectedId(b.id); refresh(); }}
        />
      )}
    </>
  );
}
