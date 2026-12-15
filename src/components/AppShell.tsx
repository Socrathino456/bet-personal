"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  FlaskConical,
  History,
  LayoutDashboard,
  RefreshCw,
  Ticket,
  Trophy,
} from "lucide-react";
import { useBetStore } from "@/hooks/useBetStore";
import { formatMoney } from "@/lib/formatters";

const NAV_ITEMS = [
  { href: "/", label: "Inicio", icon: LayoutDashboard },
  { href: "/matches", label: "Partidos", icon: CalendarClock },
  { href: "/tickets", label: "Tickets", icon: Ticket },
  { href: "/history", label: "Historial", icon: History },
] as const;

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    hydrated,
    settings,
    activeBalance,
    dailyStatus,
    marketData,
    slipSelections,
    manualCooldownRemainingSec,
    toastMessage,
    toggleSimulationMode,
    refreshMarketData,
  } = useBetStore();

  return (
    <div className="min-h-dvh bg-[#090B0E] text-[#F3F5F7]">
      {/* Mobile-first centered frame */}
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col border-x border-[#171C24]/80 bg-[#090B0E]">
        {/* Sticky Top Header */}
        <header className="sticky top-0 z-30 border-b border-[#1E242E] bg-[#090B0E]/92 backdrop-blur-md">
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
            <Link href="/" className="flex min-w-0 items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
                <Activity className="h-4 w-4" strokeWidth={2.4} />
              </div>
              <div className="min-w-0 leading-tight">
                <span className="block truncate text-sm font-semibold tracking-tight text-[#F3F5F7]">
                  Bet Personal
                </span>
                <span className="flex items-center gap-1 whitespace-nowrap text-[10px] text-[#8E98A8]">
                  <span>{marketData.source === "live" ? "Live" : "Mock"}</span>
                  <span aria-hidden="true">·</span>
                  <span>Betano</span>
                </span>
              </div>
            </Link>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                id="header-sim-toggle"
                onClick={() => toggleSimulationMode()}
                title="Cambiar entre Saldo Real y Modo Simulación"
                className={`flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-[10px] font-semibold transition-colors ${
                  settings.isSimulationMode
                    ? "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/35"
                    : "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/35"
                }`}
              >
                {settings.isSimulationMode && <FlaskConical className="h-3 w-3 shrink-0" />}
                <span>{settings.isSimulationMode ? "Sim" : "Real"}</span>
              </button>

              <div className="rounded-lg bg-[#11151B] px-2 py-1 text-right ring-1 ring-[#1F2631]">
                <span className="block whitespace-nowrap font-num text-[11px] font-semibold text-[#F3F5F7]">
                  {hydrated ? formatMoney(activeBalance, settings.currency) : "—"}
                </span>
              </div>

              <button
                type="button"
                id="header-refresh-btn"
                onClick={() => void refreshMarketData({ isManual: true })}
                disabled={marketData.loading}
                title={
                  manualCooldownRemainingSec > 0
                    ? `Cooldown activo (${Math.floor(manualCooldownRemainingSec / 60)}:${String(manualCooldownRemainingSec % 60).padStart(2, "0")})`
                    : "Actualizar partidos y cuotas"
                }
                aria-label="Actualizar partidos y cuotas"
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#11151B] ring-1 ring-[#1F2631] transition-colors disabled:opacity-50 ${
                  manualCooldownRemainingSec > 0
                    ? "text-[#586375]"
                    : "text-[#9BA4B2] hover:text-[#F3F5F7]"
                }`}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${marketData.loading ? "animate-spin text-emerald-400" : ""}`}
                />
              </button>
            </div>
          </div>

          {/* Global Stop-Loss / Stop-Win Alert Bar */}
          {hydrated && dailyStatus.stopLossHit && (
            <div className="flex items-center gap-2 border-t border-red-500/25 bg-red-500/12 px-4 py-2 text-xs text-red-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
              <p className="leading-snug">
                <strong className="font-semibold text-red-300">Stop-Loss alcanzado:</strong>{" "}
                pérdida diaria de{" "}
                <span className="font-num font-semibold">
                  {formatMoney(dailyStatus.realizedPnlToday, settings.currency)}
                </span>
                . Recomendado pausar hasta mañana.
              </p>
            </div>
          )}

          {hydrated && !dailyStatus.stopLossHit && dailyStatus.stopWinHit && (
            <div className="flex items-center gap-2 border-t border-emerald-500/25 bg-emerald-500/12 px-4 py-2 text-xs text-emerald-200">
              <Trophy className="h-4 w-4 shrink-0 text-emerald-400" />
              <p className="leading-snug">
                <strong className="font-semibold text-emerald-300">Meta Stop-Win lograda:</strong>{" "}
                ganancia diaria de{" "}
                <span className="font-num font-semibold">
                  {formatMoney(dailyStatus.realizedPnlToday, settings.currency, true)}
                </span>
                . Protege tus beneficios hoy.
              </p>
            </div>
          )}
        </header>

        {/* Main Scrollable Content */}
        <main className="flex-1 px-4 pt-4 pb-28">{children}</main>

        {/* Floating Toast Notification */}
        {toastMessage && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none fixed inset-x-0 bottom-20 z-40 mx-auto flex max-w-md justify-center px-4"
          >
            <div className="flex items-center gap-2 rounded-xl bg-[#161C25] px-3.5 py-2.5 text-xs font-medium text-[#F3F5F7] shadow-xl ring-1 ring-emerald-500/35">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>{toastMessage}</span>
            </div>
          </div>
        )}

        {/* Fixed Mobile Bottom Tab Bar */}
        <nav
          aria-label="Navegación principal"
          className="fixed inset-x-0 bottom-0 z-30 mx-auto max-w-md border-t border-[#1E242E] bg-[#0B0E13]/95 backdrop-blur-md pb-safe"
        >
          <ul className="grid grid-cols-4 px-2 pt-1.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active =
                item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              const showBadge = item.href === "/tickets" && slipSelections.length > 0;

              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className={`relative flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 text-[11px] font-medium transition-colors ${
                      active
                        ? "text-emerald-400"
                        : "text-[#838D9E] hover:text-[#D1D7E0]"
                    }`}
                  >
                    <div className="relative">
                      <Icon className="h-5 w-5" strokeWidth={active ? 2.3 : 1.9} />
                      {showBadge && (
                        <span className="absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 font-num text-[10px] font-bold text-[#090B0E]">
                          {slipSelections.length}
                        </span>
                      )}
                    </div>
                    <span>{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </div>
  );
}
