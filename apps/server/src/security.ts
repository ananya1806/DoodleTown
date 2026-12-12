import type { NextFunction, Request, Response } from "express";
import { englishDataset, englishRecommendedTransformers, RegExpMatcher } from "obscenity";
import { guardText } from "@doodle/ai";
import { IORedis } from "./redis";

export const WEB_ORIGINS = (process.env.WEB_ORIGIN ?? "http://localhost:3000").split(",").map((s) => s.trim());

/** Baseline headers for every API response (JSON is never meant to be rendered or framed). */
export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  next();
}

/**
 * CSRF defense in depth (cookies are already SameSite=Lax): a state-changing request that comes from a browser
 * must come from our own web origin. Non-browser clients send no Origin and are authenticated by cookie only.
 */
export function originCheck(req: Request, res: Response, next: NextFunction) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin && !WEB_ORIGINS.includes(origin)) return res.status(403).json({ error: "Cross-site request blocked" });
  next();
}

/** Fixed-window counter in Redis. Returns false once `limit` is exceeded within the window. */
export async function rateLimit(key: string, limit: number, windowSec: number): Promise<boolean> {
  const n = await IORedis.incr(`rl:${key}`);
  if (n === 1) await IORedis.expire(`rl:${key}`, windowSec);
  return n <= limit;
}

const profanity = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });

/** Names other players will see (display names, town names): no profanity, links, contact info or staff impersonation. */
export function checkPublicName(name: string): string | null {
  if (profanity.hasMatch(name)) return "That name isn't allowed";
  const g = guardText([name]);
  return g.ok ? null : `That name isn't allowed (${g.reason})`;
}
