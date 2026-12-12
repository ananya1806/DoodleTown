import { z } from "zod";
import type { BuildingSound } from "./sound";
export * from "./sound";
export * from "./creatures";

export const QUEUE_AI = "ai";
export const JOB_READ_DRAWING = "read-drawing";
export const CELL_SIZE = 120; // world units per plot on the map
export const MAIN_STREET = { name: "Main Street", gridW: 64, gridH: 64 };
export const PRIVATE_TOWN_GRID = { gridW: 16, gridH: 16 };

// ---- request bodies ----
export const GuestBody = z.object({ displayName: z.string().trim().min(1).max(30).optional() });
export const CreateTownBody = z.object({ name: z.string().trim().min(1).max(40) });

export const StrokeSchema = z.object({
  color: z.string().max(16),
  size: z.number().min(1).max(100),
  points: z.array(z.tuple([z.number(), z.number(), z.number()])).max(5000),
});
export type Stroke = z.infer<typeof StrokeSchema>;

export const PlaceBuildingBody = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  image: z.string().startsWith("data:image/png;base64,"),
  strokes: z.array(StrokeSchema).max(500),
});

// ---- AI output contracts (validated on every model response) ----
export const DescribeResult = z.object({
  safe: z.boolean(),
  safety_reason: z.string().max(200).default(""),
  kind: z.string().max(40),
  visual_traits: z.array(z.string().max(60)).max(8),
  text_in_image: z.string().max(100).default(""),
  description: z.string().max(300),
});
export type DescribeResult = z.infer<typeof DescribeResult>;

export const PersonaResult = z.object({
  building_name: z.string().min(1).max(50),
  resident: z.object({
    name: z.string().min(1).max(30),
    personality: z.array(z.string().max(30)).min(1).max(4),
    quirk: z.string().max(120),
    voice: z.string().max(120),
  }),
});
export type PersonaResult = z.infer<typeof PersonaResult>;

// ---- API response shapes ----
export type User = { id: string; displayName: string; isGuest: boolean };
export type Town = {
  id: string; name: string; visibility: "public" | "private";
  inviteCode: string | null; gridW: number; gridH: number; role: "owner" | "member" | null;
};
export type Resident = { id: string; name: string; personality: string[]; quirk: string; voice: string };
export type Building = {
  id: string; x: number; y: number; ownerId: string;
  status: "analyzing" | "live" | "rejected" | "hidden";
  name: string | null; description: string | null; imageUrl: string;
  rejectReason: string | null; resident: Resident | null;
  challenge: string | null; // title of the mayor's challenge this building answered (badge)
  sound: BuildingSound | null;
};

// ---- realtime (Socket.io) ----
export const EV = {
  townJoin: "town:join", cursorMove: "cursor:move", cursorUpdate: "cursor:update", cursorLeave: "cursor:leave",
  plotHeld: "plot:held", plotReleased: "plot:released",
  buildingAnalyzing: "building:analyzing", buildingLive: "building:live",
  buildingRejected: "building:rejected", buildingRemoved: "building:removed",
  gazetteNew: "gazette:new", challengeNew: "challenge:new",
  creatureRoom: "creature:room", creatureLive: "creature:live", creatureRemoved: "creature:removed",
} as const;
export const MAX_BUILDINGS_PER_USER = 3;       // Main Street
export const BUILD_COOLDOWN_SECONDS = 300;     // Main Street
export type Hold = { x: number; y: number; userId: string; userName: string; expiresAt: string };
export type CursorUpdate = { userId: string; name: string; x: number; y: number };

// ---- Phase 3: chat + memory ----
export const JOB_SUMMARIZE_CHAT = "summarize-chat";
export const DAILY_CHAT_CAP = 30;
export const EMBED_DIMS = 1536;
export const ChatBody = z.object({ message: z.string().trim().min(1).max(500) });
export const MemoriesResult = z.object({
  memories: z.array(z.object({ text: z.string().min(1).max(240), importance: z.number().int().min(1).max(10) })).max(2),
});
export type ChatMessage = { id: string; role: "user" | "assistant"; text: string; createdAt: string };

// ---- Phase 4: news + mayor ----
export const JOB_GAZETTE_ALL = "gazette-all";
export const JOB_WRITE_GAZETTE = "write-gazette";
export const JOB_CHALLENGE_ALL = "challenge-all";
export const JOB_WRITE_CHALLENGE = "write-challenge";

export const GazetteResult = z.object({
  headline: z.string().min(1).max(120),
  stories: z.array(z.object({ title: z.string().min(1).max(100), body: z.string().min(1).max(700) })).min(1).max(5),
  opinion: z.object({ author: z.string().min(1).max(30), title: z.string().min(1).max(100), body: z.string().min(1).max(600) }),
});
export type GazetteContent = z.infer<typeof GazetteResult>;
export type Gazette = GazetteContent & { date: string; createdAt: string };

export const ChallengeResult = z.object({
  title: z.string().min(1).max(80),
  prompt: z.string().min(1).max(240),
  keywords: z.array(z.string().min(2).max(20)).min(2).max(8),
});
export type Challenge = { id: string; title: string; prompt: string; endsAt: string };

// ---- Phase 5: moderation ----
export const REPORTS_TO_HIDE = 3;
export const REPORT_REASONS = ["inappropriate", "personal_info", "spam", "other"] as const;
export const ReportBody = z.object({ reason: z.enum(REPORT_REASONS), note: z.string().trim().max(200).optional() });
export const DecisionBody = z.object({ action: z.enum(["restore", "remove"]) });
export type QueueItem = {
  building: Building; reports: { reason: string; note: string | null; createdAt: string }[]; openReports: number;
};

// ---- Phase 7: creatures ----
export const JOB_READ_CREATURE = "read-creature";
