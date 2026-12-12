"use client";
import Link from "next/link";
import { Suspense, use, useCallback, useEffect, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { EV, type Gazette } from "@doodle/shared";
import { api, ApiError } from "@/lib/api";
import { useTownSocket } from "@/lib/useTownSocket";

export default function GazettePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <Suspense fallback={<p className="muted">Fetching the paper…</p>}><Paper id={id} /></Suspense>;
}

function Paper({ id }: { id: string }) {
  const date = useSearchParams().get("date") ?? undefined;
  const router = useRouter();
  const [paper, setPaper] = useState<Gazette | null | undefined>(undefined);
  const [townName, setTownName] = useState("");
  const [archive, setArchive] = useState<{ date: string; headline: string }[]>([]);
  const [canPublish, setCanPublish] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try {
      const [g, t, a] = await Promise.all([api.gazette(id, date), api.town(id), api.gazettes(id)]);
      setPaper(g.gazette); setTownName(t.town.name); setCanPublish(t.canPublish); setArchive(a);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) router.replace("/");
      else { setErr((e as Error).message); setPaper(null); }
    }
  }, [id, date, router]);
  useEffect(() => { load(); }, [load]);

  // A fresh edition (daily job or "Stop the presses!") appears without reloading.
  useTownSocket(id, { [EV.gazetteNew]: () => { setPrinting(false); if (!date) load(); else api.gazettes(id).then(setArchive).catch(() => {}); } });

  const print = async () => {
    setErr(""); setPrinting(true);
    try { await api.printGazette(id); } catch (e) { setErr((e as Error).message); setPrinting(false); }
  };

  const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });

  return (
    <div style={{ padding: "0 12px" }}>
      <div className="row" style={{ maxWidth: 900, margin: "16px auto 0" }}>
        <Link href={`/town/${id}`}>← Back to {townName || "town"}</Link>
        <span className="spacer" />
        {canPublish && <button onClick={print} disabled={printing}>{printing ? "Printing…" : "🗞️ Stop the presses!"}</button>}
      </div>
      {err && <p className="error" style={{ textAlign: "center" }}>{err}</p>}
      <article className="paper">
        <header className="masthead"><h1>The Daily Doodle Gazette</h1></header>
        <div className="dateline">
          <span>{townName}</span>
          <span>{paper ? fmt(paper.date) : ""}</span>
          <span>Price: one crayon</span>
        </div>
        {paper === undefined && <p className="muted">Fetching the paper…</p>}
        {paper === null && (
          <p style={{ textAlign: "center", padding: "40px 0" }}>
            No edition yet. The presses roll every morning for towns where something happened yesterday.
          </p>
        )}
        {paper && (
          <>
            <h2 className="headline">{paper.headline}</h2>
            <div className="columns">
              {paper.stories.map((s, i) => (
                <section className="story" key={i}><h3>{s.title}</h3><p>{s.body}</p></section>
              ))}
              <aside className="opinion story">
                <small>Opinion</small>
                <h3>{paper.opinion.title}</h3>
                <p>{paper.opinion.body}</p>
                <p style={{ marginTop: 6 }}><i>— {paper.opinion.author}</i></p>
              </aside>
            </div>
          </>
        )}
      </article>
      {archive.length > 1 && (
        <nav className="archive">
          <b>Back issues: </b>
          {archive.map((a) => (
            <Link key={a.date} href={`/town/${id}/gazette?date=${a.date}`} title={a.headline}>{a.date}</Link>
          ))}
        </nav>
      )}
    </div>
  );
}
