import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AppShell } from "@/components/AppShell";
import { BetStoreProvider } from "@/hooks/useBetStore";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "Bet Personal — Analista Cuantitativo Deportivo",
    template: "%s · Bet Personal",
  },
  description:
    "PWA móvil para gestión disciplinada de bankroll, verificación de cuotas en Betano, detección de Value Bets (EV+) y tickets con Criterio de Kelly.",
  applicationName: "Bet Personal",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Bet Personal",
  },
  formatDetection: {
    telephone: false,
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#090B0E",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="es"
      className={`${geistSans.variable} ${geistMono.variable} dark h-full antialiased`}
    >
      <body className="min-h-full bg-[#090B0E] text-[#F3F5F7] selection:bg-emerald-500/25 selection:text-emerald-200">
        <BetStoreProvider>
          <AppShell>{children}</AppShell>
        </BetStoreProvider>
      </body>
    </html>
  );
}
