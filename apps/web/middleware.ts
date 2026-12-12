import { NextResponse, type NextRequest } from "next/server";

/**
 * Strict CSP with a per-request nonce: Next.js applies the nonce to its own scripts, so no inline script
 * an attacker manages to inject can run. Dev mode needs 'unsafe-eval' for React Refresh.
 */
export function middleware(req: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV !== "production";
  const socket = process.env.NEXT_PUBLIC_SOCKET_URL ?? `http://${req.nextUrl.hostname}:4000`;
  const csp = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' blob: data:`,
    `font-src 'self'`,
    // data:/blob: — Pixi fetches a 1×1 data-URI PNG for feature detection; these can't reach any server.
    `connect-src 'self' data: blob: ${socket} ${socket.replace(/^http/, "ws")}${dev ? " ws:" : ""}`,
    `worker-src 'self' blob:`,
    `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`,
  ].join("; ");
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", csp);
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return res;
}

// Pages only: API proxy responses carry the API server's own headers.
export const config = { matcher: [{ source: "/((?!api/|_next/static|_next/image|favicon.ico).*)" }] };
