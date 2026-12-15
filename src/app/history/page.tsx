"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  CheckCircle2,
  CircleSlash,
  Trash2,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { useBetStore } from "@/hooks/useBetStore";
import { formatLocalTime, formatMoney, formatOdds } from "@/lib/formatters";
import type { BetStatus, Currency } from "@/types/betting";

interface EquityPoint {
  label: string;
  value: number;
}

function BankrollSparkline({
  points,
  currency,
}: {
  points: EquityPoint[];
  currency: Currency;
}) {
  if (points.length < 2) {
    return (
      <div className="flex h-28 items-center justify-center rounded-xl bg-[#0C1016] text-xs text-[#737F92]">
        Resuelve tu primera apuesta para graficar la evolución del bankroll.
      </div>
    );
  }

  const width = 340;
  const height = 104;
  const padX = 8;
  const padY = 12;

  const values = points.map((p) => p.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const range = Math.max(1, maxVal - minVal);

  const coords = points.map((pt, idx) => {
    const x = padX + (idx / (points.length - 1)) * (width - padX * 2);
    const y = padY + (1 - (pt.value - minVal) / range) * (height - padY * 2);
    return { x, y, ...pt };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");

  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${height} L ${coords[0].x.toFixed(1)} ${height} Z`;
  const isPositive = values[values.length - 1] >= values[0];
  const strokeColor = isPositive ? "#10B981" : "#EF4444";

  return (
    <div className="rounded-xl bg-[#0C1016] p-3 ring-1 ring-[#1B222D]">
      <div className="mb-1.5 flex items-center justify-between font-num text-[10px] text-[#7E899B]">
        <span>Inicio: {formatMoney(values[0], currency)}</span>
        <span className={isPositive ? "text-emerald-400" : "text-red-400"}>
          Actual: {formatMoney(values[values.length - 1], currency)}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-24 w-full overflow-visible"
        role="img"
        aria-label="Gráfico de evolución del saldo"
      >
        <defs>
          <linearGradient id="equityFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.0" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill="url(#equityFill)" />
        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {coords.map((pt, idx) => (
          <circle
            key={idx}
            cx={pt.x}
            cy={pt.y}
            r={idx === coords.length - 1 ? 3.5 : 2}
            fill={strokeColor}
          />
        ))}
      </svg>
    </div>
  );
}

export default function HistoryPage() {
  const {
    hydrated,
    settings,
    activeInitialBalance,
    history,
    settleBet,
    deleteBet,
  } = useBetStore();

  const [modeFilter, setModeFilter] = useState<"active" | "all">("active");
  const [statusFilter, setStatusFilter] = useState<"all" | BetStatus>("all");

  const modeScopedHistory = useMemo(() => {
    if (modeFilter === "all") return history;
    return history.filter((b) => b.isSimulation === settings.isSimulationMode);
  }, [history, modeFilter, settings.isSimulationMode]);

  const filteredHistory = useMemo(() => {
    if (statusFilter === "all") return modeScopedHistory;
    return modeScopedHistory.filter((b) => b.status === statusFilter);
  }, [modeScopedHistory, statusFilter]);

  const analytics = useMemo(() => {
    const settled = modeScopedHistory.filter(
      (b) => b.status === "won" || b.status === "lost" || b.status === "void"
    );
    const decided = settled.filter((b) => b.status === "won" || b.status === "lost");
    const wonCount = decided.filter((b) => b.status === "won").length;
    const lostCount = decided.filter((b) => b.status === "lost").length;

    const stakedDecided = decided.reduce((sum, b) => sum + b.stake, 0);
    const totalPnl =
      Math.round(decided.reduce((sum, b) => sum + b.pnl, 0) * 100) / 100;
    const roiPct = stakedDecided > 0 ? (totalPnl / stakedDecided) * 100 : 0;
    const winRatePct = decided.length > 0 ? (wonCount / decided.length) * 100 : 0;

    // Build chronological equity curve
    const chronoSettled = [...decided].reverse();
    let running = activeInitialBalance;
    const equityPoints: EquityPoint[] = [{ label: "Inicio", value: running }];
    chronoSettled.forEach((b, idx) => {
      running = Math.max(0, Math.round((running + b.pnl) * 100) / 100);
      equityPoints.push({ label: `#${idx + 1}`, value: running });
    });

    // League hit rate breakdown
    const leagueMap = new Map<
      string,
      { league: string; won: number; lost: number; pnl: number }
    >();
    decided.forEach((bet) => {
      const uniqueLeagues = Array.from(new Set(bet.selections.map((s) => s.league)));
      const share = uniqueLeagues.length > 0 ? bet.pnl / uniqueLeagues.length : bet.pnl;
      uniqueLeagues.forEach((lg) => {
        const entry = leagueMap.get(lg) ?? { league: lg, won: 0, lost: 0, pnl: 0 };
        if (bet.status === "won") entry.won += 1;
        else entry.lost += 1;
        entry.pnl = Math.round((entry.pnl + share) * 100) / 100;
        leagueMap.set(lg, entry);
      });
    });

    const leagueStats = Array.from(leagueMap.values()).sort(
      (a, b) => b.won + b.lost - (a.won + a.lost)
    );

    return {
      totalBets: modeScopedHistory.length,
      pendingCount: modeScopedHistory.filter((b) => b.status === "pending").length,
      wonCount,
      lostCount,
      stakedDecided,
      totalPnl,
      roiPct,
      winRatePct,
      equityPoints,
      leagueStats,
    };
  }, [modeScopedHistory, activeInitialBalance]);

  const statusBadge = (status: BetStatus) => {
    switch (status) {
      case "won":
        return (
          <span className="rounded-md bg-emerald-500/18 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
            Ganada
          </span>
        );
      case "lost":
        return (
          <span className="rounded-md bg-red-500/18 px-2 py-0.5 text-[10px] font-semibold text-red-300">
            Perdida
          </span>
        );
      case "void":
        return (
          <span className="rounded-md bg-[#232B38] px-2 py-0.5 text-[10px] font-semibold text-[#C5CCD8]">
            Nula
          </span>
        );
      default:
        return (
          <span className="rounded-md bg-amber-500/18 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
            Pendiente
          </span>
        );
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <section className="flex items-end justify-between">
        <div>
          <p className="text-xs font-medium tracking-wide text-[#838D9E] uppercase">
            Rendimiento &amp; Tracker
          </p>
          <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-[#F3F5F7]">
            Historial de Apuestas
          </h1>
        </div>

        <div className="inline-flex rounded-lg bg-[#11151B] p-0.5 ring-1 ring-[#1F2631]">
          <button
            type="button"
            onClick={() => setModeFilter("active")}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
              modeFilter === "active"
                ? "bg-[#1E2633] text-[#F3F5F7]"
                : "text-[#838D9E]"
            }`}
          >
            {settings.isSimulationMode ? "Simulación" : "Real"}
          </button>
          <button
            type="button"
            onClick={() => setModeFilter("all")}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
              modeFilter === "all" ? "bg-[#1E2633] text-[#F3F5F7]" : "text-[#838D9E]"
            }`}
          >
            Todas
          </button>
        </div>
      </section>

      {/* KPI Metrics Grid */}
      <section className="grid grid-cols-3 gap-2.5">
        <div className="surface-card rounded-2xl p-3">
          <span className="block text-[10px] text-[#838D9E]">ROI Neto</span>
          <span
            className={`mt-1 block font-num text-lg font-bold ${
              analytics.roiPct > 0
                ? "text-emerald-400"
                : analytics.roiPct < 0
                  ? "text-red-400"
                  : "text-[#F3F5F7]"
            }`}
          >
            {hydrated
              ? `${analytics.roiPct > 0 ? "+" : ""}${analytics.roiPct.toFixed(1)}%`
              : "—"}
          </span>
          <span className="block font-num text-[10px] text-[#6E798B]">
            {hydrated
              ? formatMoney(analytics.totalPnl, settings.currency, true)
              : "—"}
          </span>
        </div>

        <div className="surface-card rounded-2xl p-3">
          <span className="block text-[10px] text-[#838D9E]">Acierto</span>
          <span className="mt-1 block font-num text-lg font-bold text-[#F3F5F7]">
            {hydrated ? `${analytics.winRatePct.toFixed(0)}%` : "—"}
          </span>
          <span className="block font-num text-[10px] text-[#6E798B]">
            {analytics.wonCount}G · {analytics.lostCount}P
          </span>
        </div>

        <div className="surface-card rounded-2xl p-3">
          <span className="block text-[10px] text-[#838D9E]">Pendientes</span>
          <span className="mt-1 block font-num text-lg font-bold text-amber-300">
            {analytics.pendingCount}
          </span>
          <span className="block font-num text-[10px] text-[#6E798B]">
            {analytics.totalBets} totales
          </span>
        </div>
      </section>

      {/* Bankroll Evolution Chart */}
      <section className="surface-card rounded-2xl p-4 space-y-2.5">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-[#F3F5F7]">Evolución del Saldo</h2>
        </div>
        <BankrollSparkline
          points={analytics.equityPoints}
          currency={settings.currency}
        />
      </section>

      {/* League Accuracy Breakdown */}
      {analytics.leagueStats.length > 0 && (
        <section className="surface-card rounded-2xl p-4 space-y-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-[#F3F5F7]">Acierto por Liga</h2>
          </div>

          <div className="space-y-2.5">
            {analytics.leagueStats.map((lg) => {
              const total = lg.won + lg.lost;
              const pct = total > 0 ? Math.round((lg.won / total) * 100) : 0;
              return (
                <div key={lg.league} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#E2E7EF]">{lg.league}</span>
                    <span className="font-num text-[11px] text-[#9BA4B2]">
                      {pct}% ({lg.won}-{lg.lost}) ·{" "}
                      <strong
                        className={lg.pnl >= 0 ? "text-emerald-400" : "text-red-400"}
                      >
                        {formatMoney(lg.pnl, settings.currency, true)}
                      </strong>
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-[#19202B]">
                    <div
                      className="h-full rounded-full bg-emerald-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Status Filter Chips */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
        {(
          [
            { key: "all", label: "Todas" },
            { key: "pending", label: "Pendientes" },
            { key: "won", label: "Ganadas" },
            { key: "lost", label: "Perdidas" },
            { key: "void", label: "Nulas" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setStatusFilter(tab.key)}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
              statusFilter === tab.key
                ? "bg-emerald-500 font-semibold text-[#06130D]"
                : "bg-[#11151B] text-[#9BA4B2] ring-1 ring-[#1F2631] hover:text-[#F3F5F7]"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Recorded Bets Feed */}
      {filteredHistory.length === 0 ? (
        <div className="surface-card rounded-2xl p-6 text-center">
          <p className="text-sm font-medium text-[#D1D7E0]">
            Sin apuestas registradas aún
          </p>
          <p className="mt-1 text-xs text-[#838D9E]">
            Ve a la pestaña Tickets y pulsa &ldquo;Registrar apuesta&rdquo; para comenzar a
            medir tu ROI y evolución del bankroll.
          </p>
          <Link
            href="/tickets"
            className="mt-3.5 inline-flex items-center justify-center rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-[#06130D]"
          >
            Ir a Tickets
          </Link>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredHistory.map((bet) => (
            <article key={bet.id} className="surface-card rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {statusBadge(bet.status)}
                    <span className="rounded bg-[#171E29] px-1.5 py-0.5 font-num text-[10px] font-medium text-[#9BA4B2]">
                      {bet.ticketCode === "CUSTOM" ? "Custom" : `Ticket ${bet.ticketCode}`}
                    </span>
                    <span className="rounded bg-[#141A23] px-1.5 py-0.5 text-[10px] text-[#7E899B]">
                      {bet.isSimulation ? "Simulación" : "Real"}
                    </span>
                  </div>
                  <h3 className="mt-1.5 truncate text-sm font-semibold text-[#F3F5F7]">
                    {bet.title}
                  </h3>
                  <p className="font-num text-[10px] text-[#788396]">
                    {bet.dateKey} · {formatLocalTime(bet.createdAt, settings.timezone)}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => deleteBet(bet.id)}
                  aria-label="Eliminar apuesta"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#6D7788] hover:bg-[#19202B] hover:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Selections list */}
              <div className="space-y-1 rounded-xl bg-[#0D1117] p-2.5 ring-1 ring-[#1A212B]">
                {bet.selections.map((sel) => (
                  <div
                    key={sel.selectionId}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="block truncate font-medium text-[#E2E7EF]">
                        {sel.label}
                      </span>
                      <span className="block truncate text-[10px] text-[#7E899B]">
                        {sel.matchLabel} · {sel.league}
                      </span>
                    </div>
                    <span className="shrink-0 font-num text-xs font-semibold text-amber-300">
                      {formatOdds(sel.odds)}
                    </span>
                  </div>
                ))}
              </div>

              {/* Financials */}
              <div className="flex items-center justify-between font-num text-xs">
                <span className="text-[#9BA4B2]">
                  Stake: <strong className="text-[#F3F5F7]">{formatMoney(bet.stake, settings.currency)}</strong>
                </span>
                <span className="text-[#9BA4B2]">
                  Cuota: <strong className="text-amber-300">{formatOdds(bet.combinedOdds)}</strong>
                </span>
                <span
                  className={
                    bet.status === "won"
                      ? "font-semibold text-emerald-400"
                      : bet.status === "lost"
                        ? "font-semibold text-red-400"
                        : "text-[#9BA4B2]"
                  }
                >
                  {bet.status === "pending"
                    ? `Pot. +${formatMoney(bet.potentialNetProfit, settings.currency)}`
                    : formatMoney(bet.pnl, settings.currency, true)}
                </span>
              </div>

              {/* One-tap Settlement Controls */}
              <div className="grid grid-cols-3 gap-2 border-t border-[#1A212B] pt-2.5">
                <button
                  type="button"
                  onClick={() => settleBet(bet.id, "won")}
                  className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
                    bet.status === "won"
                      ? "bg-emerald-500 text-[#06130D]"
                      : "bg-[#141B24] text-emerald-300 hover:bg-emerald-500/20"
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Ganada
                </button>
                <button
                  type="button"
                  onClick={() => settleBet(bet.id, "lost")}
                  className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
                    bet.status === "lost"
                      ? "bg-red-500 text-white"
                      : "bg-[#141B24] text-red-300 hover:bg-red-500/20"
                  }`}
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Perdida
                </button>
                <button
                  type="button"
                  onClick={() => settleBet(bet.id, "void")}
                  className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
                    bet.status === "void"
                      ? "bg-[#313B4B] text-[#F3F5F7]"
                      : "bg-[#141B24] text-[#9BA4B2] hover:bg-[#1E2634]"
                  }`}
                >
                  <CircleSlash className="h-3.5 w-3.5" />
                  Nula
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
