import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Bet Personal",
    short_name: "BetPersonal",
    description:
      "Analista cuantitativo deportivo móvil: gestión de bankroll, cuotas de Betano, apuestas EV+ y tickets con Criterio de Kelly.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#090B0E",
    theme_color: "#090B0E",
    lang: "es-PE",
    categories: ["sports", "finance", "utilities"],
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/icons/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
    ],
  };
}
