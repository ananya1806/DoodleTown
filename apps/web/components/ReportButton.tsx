"use client";
import { useEffect, useState } from "react";
import { REPORT_REASONS } from "@doodle/shared";
import { api } from "@/lib/api";

const LABELS: Record<(typeof REPORT_REASONS)[number], string> = {
  inappropriate: "Inappropriate drawing", personal_info: "Shows personal info", spam: "Spam or ads", other: "Something else",
};

export default function ReportButton({ buildingId }: { buildingId: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<(typeof REPORT_REASONS)[number]>("inappropriate");
  const [note, setNote] = useState("");
  const [done, setDone] = useState("");
  useEffect(() => { setOpen(false); setDone(""); setNote(""); }, [buildingId]);

  const submit = async () => {
    try { await api.report(buildingId, reason, note || undefined); setDone("Thanks. The town council will take a look."); }
    catch (e) { setDone((e as Error).message); }
    setOpen(false);
  };

  if (done) return <p className="muted">{done}</p>;
  if (!open) return <button className="tiny" style={{ marginLeft: 0 }} onClick={() => setOpen(true)}>🚩 Report</button>;
  return (
    <div className="card" style={{ padding: 10 }}>
      {REPORT_REASONS.map((r) => (
        <label key={r} style={{ display: "block" }}>
          <input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} /> {LABELS[r]}
        </label>
      ))}
      <input style={{ width: "100%", marginTop: 6 }} maxLength={200} placeholder="Anything else? (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="row" style={{ marginTop: 6 }}>
        <button className="primary" onClick={submit}>Send report</button>
        <button onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}
