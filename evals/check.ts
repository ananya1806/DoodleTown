// Quick connectivity check for the configured AI provider: one text call, one image call, one embedding.
//   npm run ai:check
import fs from "node:fs/promises";
import path from "node:path";
import { aiEnabled, embed, modelFor, provider } from "@doodle/ai";
import { complete } from "../packages/ai/src/llm";
import { EMBED_DIMS } from "@doodle/shared";

if (!aiEnabled()) {
  console.log("No AI key configured: the app runs on the built-in mock. Put GEMINI_API_KEY=... in .env (AI_PROVIDER=gemini).");
  process.exit(1);
}
console.log(`provider: ${provider()}`);
for (const t of ["vision", "persona", "chat", "news", "embed"] as const) console.log(`  ${t.padEnd(8)} ${modelFor(t) || "(none)"}`);

async function step(name: string, fn: () => Promise<string>) {
  const t0 = Date.now();
  try { const out = await fn(); console.log(`✓ ${name} (${Date.now() - t0}ms): ${out.slice(0, 100)}`); return true; }
  catch (e: any) {
    const status = e?.status ?? e?.code ?? "";
    console.log(`✗ ${name}: ${status} ${String(e?.message ?? e).slice(0, 300)}`);
    if (status === 400 && /api key/i.test(e?.message) || status === 401 || status === 403) {
      console.log("  → The key was refused. AI Studio keys work as-is; a Vertex AI express-mode key needs GEMINI_VERTEX=1.");
    }
    if (status === 404) console.log("  → Model not found for this key. Override it in .env (e.g. VISION_MODEL=...).");
    return false;
  }
}
const png = await fs.readFile(path.join(import.meta.dirname, "cases", "safe-02.png"));
const results = [
  await step("text", () => complete({ tier: "persona", maxTokens: 50, parts: [{ text: "Reply with the single word: pong" }] })),
  await step("vision", () => complete({ tier: "vision", maxTokens: 80, parts: [{ pngBase64: png.toString("base64") }, { text: "In under 12 words, what building is drawn here and what does its sign say?" }] })),
  await step("embedding", async () => { const v = await embed("a crooked bakery"); return `${v.length} dims (need ${EMBED_DIMS})`; }),
];
process.exit(results.every(Boolean) ? 0 : 1);
