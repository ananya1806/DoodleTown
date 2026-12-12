"use client";
import { useEffect, useState, use } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api";

export default function Join({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  const router = useRouter();
  const [err, setErr] = useState("");
  useEffect(() => {
    (async () => {
      try {
        try { await api.me(); } catch (e) { if (e instanceof ApiError && e.status === 401) await api.guest(); else throw e; }
        const t = await api.join(code);
        router.replace(`/town/${t.id}`);
      } catch (e) { setErr((e as Error).message); }
    })();
  }, [code, router]);
  return <div className="page">{err ? <p className="error">{err}</p> : <p className="muted">Joining town…</p>}</div>;
}
