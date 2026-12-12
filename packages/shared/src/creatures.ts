import { z } from "zod";

export const PARTS = ["head", "body", "legs"] as const;
export type PartName = (typeof PARTS)[number];
export const PART_W = 512, PART_H = 256, STRIP_H = 40; // each part is a 512×256 strip; stitched creature is 512×768
export const CLAIM_MINUTES = 10;

export const CreateRoomBody = z.object({ mode: z.enum(["party", "solo"]) });
export const PartBody = z.object({ image: z.string().startsWith("data:image/png;base64,") });

/** Encyclopedia entry written by the AI (validated like every model output). */
export const CreatureEntry = z.object({
  name: z.string().min(1).max(40),
  species: z.string().min(1).max(60),
  habitat: z.string().min(1).max(120),
  diet: z.string().min(1).max(120),
  temperament: z.string().min(1).max(60),
  entry: z.string().min(1).max(500),
});
export type CreatureEntry = z.infer<typeof CreatureEntry>;

export type Creature = {
  id: string; name: string | null; status: "analyzing" | "live" | "rejected";
  imageUrl: string; entry: CreatureEntry | null; homeX: number | null; homeY: number | null;
  rejectReason: string | null; makers: string[]; createdAt: string;
};
export type RoomSlot = { part: PartName; state: "open" | "drawing" | "done"; by: string | null; mine: boolean };
export type CreatureRoom = {
  id: string; mode: "party" | "solo"; status: "drawing" | "complete"; createdBy: string;
  slots: RoomSlot[];
  /** The part you're drawing now, if you hold the claim. */
  myTurn: PartName | null;
  /** Only for the holder of the claim: the bottom strip of the part above (data URL). Never the whole part. */
  guide: string | null;
  creatureId: string | null;
};

// ---------------- deterministic wandering ----------------
// Every client computes the same position from (id, time), so creatures move without the server pushing positions.
const LEG_MS = 10_000; // time per leg: pause, stroll, pause (peak speed stays under ~1.4 plots/s)
const RADIUS = 3;      // plots it strays from home

function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32; // `^` yields a signed int32: >>> 0 keeps it in [0, 1)
}
function waypoint(id: string, k: number, homeX: number, homeY: number, w: number, h: number): [number, number] {
  const ang = hash01(`${id}:${k}:a`) * Math.PI * 2, dist = Math.sqrt(hash01(`${id}:${k}:d`)) * RADIUS;
  const clamp = (v: number, max: number) => Math.min(max - 0.5, Math.max(0.5, v));
  return [clamp(homeX + Math.cos(ang) * dist, w), clamp(homeY + Math.sin(ang) * dist, h)];
}
/** Position (plot units, may be fractional) and facing (-1 left, 1 right) of a creature at time `t` (ms). */
export function creaturePosition(id: string, homeX: number, homeY: number, t: number, gridW: number, gridH: number) {
  const k = Math.floor(t / LEG_MS), f = (t % LEG_MS) / LEG_MS;
  const ease = f < 0.15 ? 0 : f > 0.85 ? 1 : (1 - Math.cos(((f - 0.15) / 0.7) * Math.PI)) / 2; // pause, stroll, pause
  const [x0, y0] = waypoint(id, k, homeX, homeY, gridW, gridH), [x1, y1] = waypoint(id, k + 1, homeX, homeY, gridW, gridH);
  return { x: x0 + (x1 - x0) * ease, y: y0 + (y1 - y0) * ease, facing: x1 >= x0 ? 1 : -1 };
}
