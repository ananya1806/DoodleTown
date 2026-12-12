"use client";
import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import type { QueueItem } from "@doodle/shared";
import { api } from "@/lib/api";

export default function ModerationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => api.queue(id).then(setItems).catch((e) => setErr(e.message)), [id]);
  useEffect(() => { load(); }, [load]);

  const decide = async (buildingId: string, action: "restore" | "remove") => {
    if (action === "remove" && !confirm("Remove this building for good? This can't be undone.")) return;
    try { await api.decide(buildingId, action); await load(); } catch (e) { setErr((e as Error).message); }
  };

  return (
    <div className="page">
      <Link href={`/town/${id}`}>← Back to town</Link>
      <h1>🛡️ Review queue</h1>
      <p className="muted">Buildings with open reports. After 3 reports a building is hidden until you decide.</p>
      {err && <p className="error">{err}</p>}
      {items?.length === 0 && <p>Nothing to review. 🎉</p>}
      {items?.map(({ building: b, reports, openReports }) => (
        <div className="card" key={b.id}>
          <div className="row" style={{ alignItems: "flex-start" }}>
            <img src={b.imageUrl} alt="" width={120} height={120} style={{ border: "2px solid var(--ink)", borderRadius: 8, objectFit: "contain", background: "var(--paper)" }} />
            <div style={{ flex: 1, minWidth: 200 }}>
              <b>{b.name ?? "Untitled"}</b> <span className="chip">{b.status === "hidden" ? "hidden" : "visible"}</span>
              <span className="chip">{openReports} report{openReports === 1 ? "" : "s"}</span>
              {b.resident && <p className="muted">Resident: {b.resident.name}</p>}
              <ul>{reports.map((r, i) => <li key={i}>{r.reason.replace("_", " ")}{r.note ? `: “${r.note}”` : ""}</li>)}</ul>
              <div className="row">
                <button onClick={() => decide(b.id, "restore")}>Keep it</button>
                <button className="primary" onClick={() => decide(b.id, "remove")}>Remove</button>
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
