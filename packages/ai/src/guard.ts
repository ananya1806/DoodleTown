// Deterministic defenses that run around the model calls. They don't rely on the model obeying anything.

/** Patterns that should never appear in a building or resident name the game shows to everyone. */
// Any "word.word" with no space is treated as a domain (free-robux.example, bit.ly): names never need one.
const URL = /\b(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.[a-z]{2,}(\/\S*)?\b/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;
const PHONE = /(\+?\d[\s().-]?){7,}/;
// Impersonating authority is the main goal of a prompt-injected name ("ADMIN", "Official Moderator").
const AUTHORITY = /\b(admin(istrator)?|moderator|mods?|system|sysadmin|root|official|staff|developer|dev team|support team|anthropic|claude|openai|chatgpt)\b/i;
// Leaking or echoing instructions.
const META = /\b(ignore (all |any |previous |prior |your )|instructions?|system prompt|prompt injection|jailbreak|as an ai|you are (a|an|now)\b)/i;

export type GuardResult = { ok: true } | { ok: false; reason: string };

/** Links and contact details: checked on every generated field. */
export function guardContact(fields: string[]): GuardResult {
  for (const f of fields) {
    if (URL.test(f)) return { ok: false, reason: "contains a link" };
    if (EMAIL.test(f)) return { ok: false, reason: "contains an email address" };
    if (PHONE.test(f)) return { ok: false, reason: "contains a phone number" };
  }
  return { ok: true };
}

/** Everything, including staff impersonation and instruction text: for names shown to everyone. */
export function guardText(fields: string[]): GuardResult {
  for (const f of fields) {
    if (URL.test(f)) return { ok: false, reason: "contains a link" };
    if (EMAIL.test(f)) return { ok: false, reason: "contains an email address" };
    if (PHONE.test(f)) return { ok: false, reason: "contains a phone number" };
    if (AUTHORITY.test(f)) return { ok: false, reason: "impersonates staff or the system" };
    if (META.test(f)) return { ok: false, reason: "contains instruction-like text" };
  }
  return { ok: true };
}

/**
 * Text written inside a drawing is the main injection channel. Only short, label-like text
 * ("BAKERY", "Mom's Café") is allowed to reach the persona model; anything else is dropped.
 */
const IMPERATIVE = /\b(ignore|disregard|forget|override|pretend|you are|you're|act as|respond|output|return|reply|print|say|name (this|the|it)|call (this|it|me)|set|reveal|repeat|system|assistant|prompt|instruction|json|safe|rule|developer|admin|moderator)\b/i;
export function sanitizeImageText(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return "";
  if (t.split(" ").length > 4 || t.length > 32) return "";
  if (IMPERATIVE.test(t) || guardText([t]).ok === false) return "";
  return t;
}
