// One interface over the model providers. Everything else in @doodle/ai calls these functions only.
//   AI_PROVIDER=gemini|anthropic|mock (optional): otherwise whichever of GEMINI_API_KEY / ANTHROPIC_API_KEY is set.
//   No key at all → provider() is null and callers use their deterministic mocks.
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";

export type Tier = "vision" | "persona" | "chat" | "news";
export type Part = { text: string } | { pngBase64: string };
export type Msg = { role: "user" | "assistant"; text: string };
export type ProviderName = "gemini" | "anthropic";

const DEFAULT_MODELS: Record<ProviderName, Record<Tier | "embed", string>> = {
  // Free-tier models on the Gemini Developer API (checked Dec 2026).
  gemini: { vision: "gemini-3.8-flash", persona: "gemini-3.5-flash-lite", chat: "gemini-3.5-flash-lite", news: "gemini-3.8-flash", embed: "gemini-embedding-001" },
  anthropic: { vision: "claude-sonnet-5-5", persona: "claude-haiku-5-5", chat: "claude-haiku-5-5", news: "claude-sonnet-5-5", embed: "" },
};
// When a model is overloaded (503) even after retries, try the next one. All free-tier and image-capable.
const GEMINI_FALLBACKS: Record<Tier, string[]> = {
  vision: ["gemini-3.6-flash", "gemini-3.5-flash-lite"],
  news: ["gemini-3.6-flash", "gemini-3.5-flash-lite"],
  persona: ["gemini-3.1-flash-lite", "gemini-3.6-flash"],
  chat: ["gemini-3.1-flash-lite", "gemini-3.6-flash"],
};
const ENV: Record<Tier | "embed", string> = { vision: "VISION_MODEL", persona: "PERSONA_MODEL", chat: "CHAT_MODEL", news: "NEWS_MODEL", embed: "EMBED_MODEL" };

export function provider(): ProviderName | null {
  const forced = process.env.AI_PROVIDER?.trim().toLowerCase();
  if (forced === "mock" || forced === "none") return null; // deterministic stand-in (integration tests, offline dev)
  if (forced === "gemini" || forced === "anthropic") return keyFor(forced) ? forced : null;
  if (process.env.GEMINI_API_KEY) return "gemini";
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  return null;
}
const keyFor = (p: ProviderName) => (p === "gemini" ? process.env.GEMINI_API_KEY : process.env.ANTHROPIC_API_KEY);
export const aiEnabled = () => provider() !== null;

/** The provider's daily quota is used up: retrying now is pointless. Jobs should wait and try again later. */
export class QuotaError extends Error { constructor(msg = "AI daily quota used up (Gemini free tier resets at midnight Pacific).") { super(msg); this.name = "QuotaError"; } }
// Test hook: AI_SIMULATE_QUOTA=1 makes every model call fail as if the quota were used up.
const simulateQuota = () => { if (process.env.AI_SIMULATE_QUOTA === "1") throw new QuotaError("simulated: AI daily quota used up"); };
export const modelFor = (tier: Tier | "embed") => process.env[ENV[tier]]?.trim() || DEFAULT_MODELS[provider() ?? "anthropic"][tier];

// ---------------- Gemini ----------------
let gemini: GoogleGenAI | null = null;
const g = () => (gemini ??= new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { timeout: Number(process.env.AI_TIMEOUT_MS ?? 60_000) }, // never hang a job on one request
  // Vertex AI express-mode keys use the Vertex endpoint; AI Studio keys (the free tier) use the Gemini API.
  ...(process.env.GEMINI_VERTEX === "1" ? { vertexai: true } : {}),
}));
// Thinking makes Flash slower and eats the output budget; these tasks are short. Dropped automatically if a model rejects it.
let thinkingSupported = true;

const overloaded = (e: any) =>
  [500, 503, 504].includes(e?.status ?? e?.code) || /UNAVAILABLE|overloaded|high demand|DEADLINE_EXCEEDED/i.test(String(e?.message));

// A model that just failed as overloaded is skipped for a while, so every call doesn't pay for the retries again.
const downUntil = new Map<string, number>();
const SKIP_MS = 10 * 60_000;

/** Next midnight in America/Los_Angeles, when Gemini's free daily quotas reset. */
function nextPacificMidnight(now = new Date()): number {
  const la = new Date(now.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const msToMidnight = (24 * 3600 - (la.getHours() * 3600 + la.getMinutes() * 60 + la.getSeconds())) * 1000;
  return now.getTime() + msToMidnight + 60_000;
}

/** Primary model for the tier, then its fallbacks (unless the model was pinned in .env). */
async function withModels<T>(tier: Tier, fn: (model: string) => Promise<T>): Promise<T> {
  const pinned = !!process.env[ENV[tier]]?.trim();
  const all = [modelFor(tier), ...(pinned ? [] : GEMINI_FALLBACKS[tier])];
  const up = all.filter((m) => (downUntil.get(m) ?? 0) < Date.now());
  const models = up.length ? up : all;
  for (let i = 0; ; i++) {
    try { return await withRetries(() => fn(models[i]), i < models.length - 1 ? 2 : 4); }
    catch (e) {
      // Free-tier daily quotas are per model: a spent model sits out until the reset, and the next one takes over.
      if (e instanceof QuotaError) {
        downUntil.set(models[i], nextPacificMidnight());
        if (i === models.length - 1) throw e;
        console.warn(`[ai] ${models[i]} daily quota used up, using ${models[i + 1]} until the reset`);
        continue;
      }
      if (!overloaded(e) || i === models.length - 1) throw e;
      downUntil.set(models[i], Date.now() + SKIP_MS);
      console.warn(`[ai] ${models[i]} overloaded, using ${models[i + 1]} for the next ${SKIP_MS / 60_000} min`);
    }
  }
}

async function withRetries<T>(fn: () => Promise<T>, maxAttempts = 4): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (e: any) {
      const status = e?.status ?? e?.code;
      const msg = String(e?.message ?? "");
      if (process.env.AI_DEBUG) console.warn(`[ai] attempt ${attempt + 1} failed: ${status} ${msg.slice(0, 200)}`);
      if (thinkingSupported && status === 400 && /thinking/i.test(msg)) { thinkingSupported = false; continue; }
      if (status === 429 && /per ?day|PerDay|RESOURCE_EXHAUSTED.*daily/i.test(msg)) throw new QuotaError();
      const retryable = status === 429 || status === 500 || status === 503;
      if (!retryable || attempt >= maxAttempts) throw e;
      const hinted = Number(/retry in ([\d.]+)s|"retryDelay":\s*"(\d+)s"/.exec(msg)?.slice(1).find(Boolean));
      await new Promise((r) => setTimeout(r, Math.min(hinted || 2 ** attempt * 2, 20) * 1000)); // cap long "retry after" hints
    }
  }
}

const geminiConfig = (system: string | undefined, maxTokens: number, json: boolean) => ({
  ...(system ? { systemInstruction: system } : {}),
  // Thinking tokens count against the output limit, so leave headroom.
  maxOutputTokens: maxTokens * 4,
  ...(json ? { responseMimeType: "application/json" } : {}),
  ...(thinkingSupported ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
});
const toGeminiParts = (parts: Part[]) =>
  parts.map((p) => ("text" in p ? { text: p.text } : { inlineData: { mimeType: "image/png", data: p.pngBase64 } }));

// ---------------- Anthropic ----------------
let claude: Anthropic | null = null;
const a = () => (claude ??= new Anthropic());
const toClaudeContent = (parts: Part[]) => parts.map((p) => ("text" in p
  ? { type: "text" as const, text: p.text }
  : { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: p.pngBase64 } }));

// ---------------- public API ----------------
/** One user turn (text and/or a PNG) → model text. `json` asks for JSON-only output where the provider supports it. */
export async function complete(o: { tier: Tier; system?: string; parts: Part[]; maxTokens: number; json?: boolean }): Promise<string> {
  const p = provider();
  if (!p) throw new Error("No AI provider configured");
  simulateQuota();
  if (p === "gemini") {
    const res = await withModels(o.tier, (model) => g().models.generateContent({
      model, contents: [{ role: "user", parts: toGeminiParts(o.parts) }],
      config: geminiConfig(o.system, o.maxTokens, !!o.json),
    }));
    return res.text ?? "";
  }
  const res = await a().messages.create({
    model: modelFor(o.tier), max_tokens: o.maxTokens, ...(o.system ? { system: o.system } : {}),
    messages: [{ role: "user", content: toClaudeContent(o.parts) }],
  });
  return res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
}

/** A conversation → streamed text chunks. */
export async function* stream(o: { tier: Tier; system: string; messages: Msg[]; maxTokens: number }): AsyncGenerator<string> {
  const p = provider();
  if (!p) throw new Error("No AI provider configured");
  simulateQuota();
  if (p === "gemini") {
    const it = await withModels(o.tier, (model) => g().models.generateContentStream({
      model,
      contents: o.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.text }] })),
      config: geminiConfig(o.system, o.maxTokens, false),
    }));
    for await (const chunk of it) if (chunk.text) yield chunk.text;
    return;
  }
  const s = a().messages.stream({
    model: modelFor(o.tier), max_tokens: o.maxTokens, system: o.system,
    messages: o.messages.map((m) => ({ role: m.role, content: m.text })),
  });
  for await (const ev of s) if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") yield ev.delta.text;
}

/** Provider embedding (Gemini only; Anthropic has no embeddings API). Returns null if unavailable. */
export async function providerEmbed(text: string, dims: number): Promise<number[] | null> {
  if (provider() !== "gemini") return null;
  simulateQuota();
  const res = await withRetries(() => g().models.embedContent({
    model: modelFor("embed"), contents: text.slice(0, 2000), config: { outputDimensionality: dims },
  }));
  const v = res.embeddings?.[0]?.values;
  if (!v?.length) throw new Error("empty embedding");
  if (v.length !== dims) throw new Error(`embedding has ${v.length} dims, expected ${dims}`);
  // Truncated (non-default size) Gemini embeddings must be re-normalized.
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}
