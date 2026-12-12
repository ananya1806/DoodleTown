import type { Building, Challenge, ChatMessage, Creature, CreatureRoom, Gazette, Hold, QueueItem, Stroke, Town, User } from "@doodle/shared";

export class ApiError extends Error { constructor(public status: number, msg: string) { super(msg); } }

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init, credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}
const post = <T,>(p: string, body?: unknown) => call<T>(p, { method: "POST", body: JSON.stringify(body ?? {}) });

export const api = {
  me: () => call<User>("/me"),
  guest: (displayName?: string) => post<User>("/auth/guest", { displayName }),
  towns: () => call<Town[]>("/towns"),
  createTown: (name: string) => post<Town>("/towns", { name }),
  join: (code: string) => post<Town>(`/towns/join/${encodeURIComponent(code)}`),
  town: (id: string) => call<{ town: Town; buildings: Building[]; holds: Hold[]; challenge: Challenge | null; canPublish: boolean; canModerate: boolean; creatures: Creature[] }>(`/towns/${id}`),
  hold: (id: string, x: number, y: number) => post<{ expiresAt: string }>(`/towns/${id}/plots/${x}/${y}/hold`),
  release: (id: string, x: number, y: number) => post<void>(`/towns/${id}/plots/${x}/${y}/release`),
  building: (id: string) => call<Building>(`/buildings/${id}`),
  remove: (id: string) => call<void>(`/buildings/${id}`, { method: "DELETE" }),
  chatHistory: (residentId: string) => call<{ messages: ChatMessage[]; remaining: number }>(`/residents/${residentId}/chat`),
  endChat: (residentId: string) => post<void>(`/residents/${residentId}/chat/end`),
  /** Streams the resident's reply, calling onChunk as text arrives. */
  chat: async (residentId: string, message: string, onChunk: (t: string) => void, onRemaining?: (n: number) => void) => {
    const res = await fetch(`/api/residents/${residentId}/chat`, {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }),
    });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? `Chat failed (${res.status})`);
    const left = res.headers.get("X-Chat-Remaining");
    if (left !== null) onRemaining?.(Number(left));
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onChunk(dec.decode(value, { stream: true }));
    }
  },
  gazette: (townId: string, date?: string) => call<{ gazette: Gazette | null }>(`/towns/${townId}/gazette/${date ?? "latest"}`),
  gazettes: (townId: string) => call<{ date: string; headline: string }[]>(`/towns/${townId}/gazettes`),
  printGazette: (townId: string) => post<{ queued: boolean }>(`/towns/${townId}/gazette/print`),
  newChallenge: (townId: string) => post<{ queued: boolean }>(`/towns/${townId}/challenge/new`),
  report: (buildingId: string, reason: string, note?: string) => post<{ ok: boolean; hidden: boolean }>(`/buildings/${buildingId}/report`, { reason, note }),
  queue: (townId: string) => call<QueueItem[]>(`/towns/${townId}/moderation`),
  decide: (buildingId: string, action: "restore" | "remove") => post<{ ok: boolean }>(`/moderation/buildings/${buildingId}/decision`, { action }),
  creatureRooms: (townId: string) => call<CreatureRoom[]>(`/towns/${townId}/creature-rooms`),
  createRoom: (townId: string, mode: "party" | "solo") => post<CreatureRoom>(`/towns/${townId}/creature-rooms`, { mode }),
  room: (roomId: string) => call<CreatureRoom>(`/creature-rooms/${roomId}`),
  claim: (roomId: string) => post<CreatureRoom>(`/creature-rooms/${roomId}/claim`),
  releaseClaim: (roomId: string) => post<void>(`/creature-rooms/${roomId}/release`),
  submitPart: (roomId: string, image: string) => post<CreatureRoom>(`/creature-rooms/${roomId}/parts`, { image }),
  removeCreature: (id: string) => call<void>(`/creatures/${id}`, { method: "DELETE" }),
  place: (id: string, body: { x: number; y: number; image: string; strokes: Stroke[] }) =>
    post<Building>(`/towns/${id}/buildings`, body),
};
