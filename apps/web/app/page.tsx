"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Town, User } from "@doodle/shared";
import { api, ApiError } from "@/lib/api";

export default function Home() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [towns, setTowns] = useState<Town[]>([]);
  const [name, setName] = useState("");
  const [townName, setTownName] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try { setUser(await api.me()); setTowns(await api.towns()); }
    catch (e) { if (e instanceof ApiError && e.status === 401) setUser(null); else setErr((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const run = (fn: () => Promise<unknown>) => async () => {
    setErr("");
    try { await fn(); await load(); } catch (e) { setErr((e as Error).message); }
  };

  if (user === undefined) return <div className="page muted">Loading…</div>;

  return (
    <div className="page">
      <h1>🏘️ Doodle Town</h1>
      <p>Draw a building. Someone moves in.</p>
      {err && <p className="error">{err}</p>}

      {user === null ? (
        <div className="card row">
          <input placeholder="Your name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="primary" onClick={run(() => api.guest(name || undefined))}>Enter as guest</button>
        </div>
      ) : (
        <>
          <p className="muted">Signed in as {user.displayName}</p>
          <h2>Towns</h2>
          {towns.map((t) => (
            <div className="card row" key={t.id}>
              <Link href={`/town/${t.id}`}><b>{t.name}</b></Link>
              <span className="chip">{t.visibility === "public" ? "public" : "private"}</span>
              <span className="muted">{t.gridW}×{t.gridH}</span>
              <span className="spacer" />
              {t.inviteCode && <span className="muted">invite: <code>{t.inviteCode}</code></span>}
            </div>
          ))}
          <h2>New private town</h2>
          <div className="row">
            <input placeholder="Town name" value={townName} onChange={(e) => setTownName(e.target.value)} />
            <button className="primary" disabled={!townName.trim()} onClick={run(async () => { await api.createTown(townName.trim()); setTownName(""); })}>Create</button>
          </div>
          <h2>Join with a code</h2>
          <div className="row">
            <input placeholder="Invite code" value={code} onChange={(e) => setCode(e.target.value)} />
            <button disabled={!code.trim()} onClick={run(async () => { await api.join(code.trim()); setCode(""); })}>Join</button>
          </div>
        </>
      )}
    </div>
  );
}
