import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "Voice Agent",
  description: "Local personal AI with voice chat, interruptions, and conversation memory.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
