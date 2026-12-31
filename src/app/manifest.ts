import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "ZumZum",
    short_name: "ZumZum",
    description: "O caderno de reuniões do time: grava, transcreve, resume e compartilha.",
    lang: "pt-BR",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#FEFEFC",
    theme_color: "#FEFEFC",
    share_target: {
      action: "/compartilhar",
      method: "POST",
      enctype: "multipart/form-data",
      params: { files: [{ name: "audio", accept: ["audio/*", "video/mp4", "video/3gpp", ".m4a", ".mp3", ".aac", ".amr", ".3gp", ".ogg", ".opus", ".wav", ".flac"] }] },
    },
    icons: [
      { src: "/pwa/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/pwa/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
