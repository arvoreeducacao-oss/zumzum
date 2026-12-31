import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Figtree, Inter, Newsreader } from "next/font/google";
import { NONCE_HEADER } from "@/lib/content-security";
import { EXTENSION_READY_SNIPPET } from "@/lib/extension-handoff";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-inter", display: "swap" });
const newsreader = Newsreader({ subsets: ["latin"], axes: ["opsz"], variable: "--font-newsreader", display: "swap" });
const figtree = Figtree({ subsets: ["latin"], variable: "--font-figtree", display: "swap", preload: false });

export const metadata: Metadata = {
  title: { default: "ZumZum", template: "%s · ZumZum" },
  description: "O caderno de reuniões do time: grava, transcreve, resume e compartilha.",
  robots: { index: false, follow: false },
};

const STATUS_BAR_STYLE_SNIPPET = `if(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches){document.getElementById("status-bar-style").setAttribute("content","black-translucent")}`;

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FEFEFC" },
    { media: "(prefers-color-scheme: dark)", color: "#121210" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return (
    <html lang="pt-BR" className={`${inter.variable} ${newsreader.variable} ${figtree.variable}`}>
      <head>
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="tools-app" content="edge-to-edge" />
        <meta id="status-bar-style" name="apple-mobile-web-app-status-bar-style" content="default" />
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: STATUS_BAR_STYLE_SNIPPET }} />
      </head>
      <body>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: EXTENSION_READY_SNIPPET }} />
        <div className="top-edge" aria-hidden="true" />
        {children}
      </body>
    </html>
  );
}
