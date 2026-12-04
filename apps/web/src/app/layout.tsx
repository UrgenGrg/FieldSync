import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "FieldSync — Supervisor Console (N1)",
  description:
    "N1 Core Sync & Correction Supervisor Console for reviewing synced field submissions, tracking delivery vs. acknowledgment receipts, and requesting append-only revisions.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
