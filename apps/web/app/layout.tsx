import "./globals.css";
import type { ReactNode } from "react";

// Render per request so Next.js can stamp the CSP nonce (from middleware.ts) onto its scripts.
export const dynamic = "force-dynamic";

export const metadata = { title: "Doodle Town", description: "A hand-drawn town that comes alive" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
