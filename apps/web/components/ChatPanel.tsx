"use client";
import { useEffect, useRef, useState } from "react";
import type { ChatMessage, Resident } from "@doodle/shared";
import { api } from "@/lib/api";

type Msg = Pick<ChatMessage, "role" | "text"> & { key: string };

export default function ChatPanel({ resident }: { resident: Resident }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [err, setErr] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const talked = useRef(false);

  useEffect(() => {
    talked.current = false;
    api.chatHistory(resident.id).then((d) => {
      setMsgs(d.messages.map((m) => ({ role: m.role, text: m.text, key: m.id })));
      setRemaining(d.remaining);
    }).catch((e) => setErr(e.message));
    // Leaving the chat turns it into memories right away (instead of waiting for the debounce).
    return () => { if (talked.current) api.endChat(resident.id).catch(() => {}); };
  }, [resident.id]);

  useEffect(() => { log.current?.scrollTo(0, log.current.scrollHeight); }, [msgs]);

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setInput(""); setErr(""); setBusy(true); talked.current = true;
    const replyKey = `r${Date.now()}`;
    setMsgs((m) => [...m, { role: "user", text, key: `u${Date.now()}` }, { role: "assistant", text: "", key: replyKey }]);
    try {
      await api.chat(resident.id, text, (chunk) =>
        setMsgs((m) => m.map((x) => (x.key === replyKey ? { ...x, text: x.text + chunk } : x))),
        (left) => setRemaining(left));
    } catch (e) {
      setErr((e as Error).message);
      setMsgs((m) => m.filter((x) => x.key !== replyKey));
    } finally { setBusy(false); }
  };

  return (
    <div className="chat">
      <div className="chatlog" ref={log}>
        {!msgs.length && <p className="muted">Say hi to {resident.name}!</p>}
        {msgs.map((m) => (
          <div key={m.key} className={`bubble ${m.role}`}>{m.text || "…"}</div>
        ))}
      </div>
      <div className="row">
        <input style={{ flex: 1, minWidth: 0 }} maxLength={500} placeholder={`Talk to ${resident.name}…`} value={input}
          onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && send()} disabled={busy} />
        <button className="primary" onClick={send} disabled={busy || !input.trim()}>Send</button>
      </div>
      {remaining !== null && <p className="muted" style={{ margin: "4px 0 0" }}>{remaining} messages left today</p>}
      {err && <p className="error">{err}</p>}
    </div>
  );
}
