import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { bootScript } from "@/lib/boot-script.ts";
import "./globals.css";

export const metadata: Metadata = {
  title: "HELIX",
  description: "Collect problems, understand your applications, coordinate agents and get software fixed.",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 20x20 24x24 28x28 32x32 48x48 64x64" },
      { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
    ],
    apple: "/apple-touch-icon.png",
  },
  manifest: "/manifest.webmanifest",
  robots: { index: false, follow: false },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f6f6" },
    { media: "(prefers-color-scheme: dark)", color: "#101010" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The boot script sets class and data attributes before React starts.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* A constant from this repository, never anything a person typed. */}
        <script dangerouslySetInnerHTML={{ __html: bootScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
