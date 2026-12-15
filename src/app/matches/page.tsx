"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertCircle,
  Calculator,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Filter,
  Flame,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  TrendingDown,
  WifiOff,
} from "lucide-react";
import { useBetStore } from "@/hooks/useBetStore";
import { getSportLabel } from "@/lib/engine/probabilityEngine";
import { computeSingleBetRecommendation } from "@/lib/engine/ticketBuilder";
import {
  formatLocalDateHeader,
  formatLocalTime,
  formatMoney,
  formatOdds,
  formatPercent,
  getMarketShortBadge,
  getMarketTypeLabel,
} from "@/lib/formatters";
import type {
  AutoRefreshIntervalMinutes,
  FormResult,
  MarketCategory,
  MatchWithAnalysis,
  OddsMovement,
  SportType,
} from "@/types/betting";

function FormBadge({ result }: { result: FormResult }) {
  const styles: Record<FormResult, string> = {
    W: "bg-emerald-500/20 text-emerald-300",
    D: "bg-[#252D3A] text-[#C5CCD8]",
    L: "bg-red-500/20 text-red-300",
  };
  return (
    <span
      className={`inline-flex h-4 w-4 items-center justify-center rounded font-num text-[9px] font-bold ${styles[result]}`}
    >
      {result === "W" ? "G" : result === "D" ? "E" : "P"}
    </span>
  );
}

function OddsMovementIndicator({ movement }: { movement?: OddsMovement }) {
  if (!movement || movement.direction === "flat") return null;

  if (movement.isStrongDrop) {
    return (
      <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 font-num text-[9.5px] font-bold text-amber-300 ring-1 ring-amber-500/40">
        ↓ {movement.deltaPct.toFixed(1)}% · {formatOdds(movement.previousOdds)} →{" "}
        {formatOdds(movement.currentOdds)}
      </span>
    );
  }

  return (
    <span
      title={`Movimiento: ${formatOdds(movement.previousOdds)} → ${formatOdds(movement.currentOdds)} (${movement.deltaPct > 0 ? "+" : ""}${movement.deltaPct.toFixed(1)}%)`}
      className={`font-num text-[11px] font-bold ${
        movement.direction === "down" ? "text-amber-300" : "text-sky-300"
      }`}
    >
      {movement.direction === "down" ? "↓" : "↑"}
    </span>
  );
}

const FOOTBALL_MARKET_TABS: Array<{ key: MarketCategory; label: string }> = [
  { key: "principal", label: "Principal (1X2 / Doble Op.)" },
  { key: "goals_btts", label: "Goles / BTTS" },
  { key: "specials", label: "Especiales (Córners / Tarj. / Rem.)" },
];

const REFRESH_OPTIONS: Array<{ value: AutoRefreshIntervalMinutes; label: string }> = [
  { value: 15, label: "15m" },
  { value: 30, label: "30m" },
  { value: 60, label: "60m" },
  { value: 0, label: "Manual" },
];

function formatCooldownClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function MatchesPage() {
  const {
    settings,
    activeBalance,
    budget,
    marketData,
    slipSelections,
    customOddsOverrides,
    analyzingMatchIds,
    autoRefreshMinutes,
    manualCooldownRemainingSec,
    isOnline,
    setAutoRefreshMinutes,
    refreshMarketData,
    toggleSlipSelection,
    setCustomOdds,
    analyzeMatchOnDemand,
    recordCustomBet,
  } = useBetStore();

  const [query, setQuery] = useState("");
  const [timeTab, setTimeTab] = useState<"upcoming" | "live_finished">("upcoming");
  const [sportFilter, setSportFilter] = useState<"all" | SportType>("all");
  const [leagueFilter, setLeagueFilter] = useState<string>("all");
  const [onlyBetano, setOnlyBetano] = useState(false);
  const [onlyWithOdds, setOnlyWithOdds] = useState(false);
  const [onlyValue, setOnlyValue] = useState(false);
  const [onlyDroppingOdds, setOnlyDroppingOdds] = useState(false);
  const [expandedMatchIds, setExpandedMatchIds] = useState<Record<string, boolean>>({});
  const [matchCategoryTab, setMatchCategoryTab] = useState<Record<string, MarketCategory>>({});

  const upcomingMatches = useMemo(
    () => marketData.matches.filter((m) => m.isPreMatch),
    [marketData.matches]
  );

  const liveOrFinishedMatches = useMemo(
    () => marketData.matches.filter((m) => !m.isPreMatch),
    [marketData.matches]
  );

  const activeTimeMatches =
    timeTab === "upcoming" ? upcomingMatches : liveOrFinishedMatches;

  const otherSportCount = useMemo(
    () => activeTimeMatches.filter((m) => m.sport === "other").length,
    [activeTimeMatches]
  );

  const leagues = useMemo(() => {
    const set = new Set<string>();
    activeTimeMatches.forEach((m) => {
      if (sportFilter === "all") {
        if (m.sport !== "other") set.add(m.league);
      } else if (m.sport === sportFilter) {
        set.add(m.league);
      }
    });
    return Array.from(set);
  }, [activeTimeMatches, sportFilter]);

  const filteredMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activeTimeMatches.filter((match) => {
      if (sportFilter !== "all" && match.sport !== sportFilter) return false;
      if (leagueFilter !== "all" && match.league !== leagueFilter) return false;
      if (onlyBetano && match.oddsSource !== "betano") return false;
      if (onlyWithOdds && !match.hasOdds) return false;
      if (onlyValue && match.valueBetCount === 0) return false;
      if (onlyDroppingOdds && match.droppingOddsCount === 0) return false;
      if (q) {
        const haystack = `${match.homeTeam} ${match.awayTeam} ${match.league} ${match.leagueCountry}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [
    activeTimeMatches,
    query,
    sportFilter,
    leagueFilter,
    onlyBetano,
    onlyWithOdds,
    onlyValue,
    onlyDroppingOdds,
  ]);

  const groupedBySport = useMemo(() => {
    const sportOrder: SportType[] = ["football", "basketball", "other"];
    return sportOrder
      .map((sport) => {
        const matchesForSport = filteredMatches.filter((m) => m.sport === sport);
        const leagueMap = new Map<string, MatchWithAnalysis[]>();
        matchesForSport.forEach((m) => {
          const list = leagueMap.get(m.league) ?? [];
          list.push(m);
          leagueMap.set(m.league, list);
        });
        return {
          sport,
          label: getSportLabel(sport),
          leagues: Array.from(leagueMap.entries()).map(([leagueName, items]) => ({
            leagueName,
            country: items[0]?.leagueCountry ?? "",
            matches: items.sort(
              (a, b) =>
                new Date(a.commenceTime).getTime() - new Date(b.commenceTime).getTime()
            ),
          })),
        };
      })
      .filter((group) => group.leagues.length > 0);
  }, [filteredMatches]);

  const handleOpenOrAnalyzeMatch = (match: MatchWithAnalysis) => {
    const currentlyExpanded = Boolean(expandedMatchIds[match.id]);
    setExpandedMatchIds((prev) => ({ ...prev, [match.id]: !currentlyExpanded }));

    if (!currentlyExpanded && !match.hasOdds && !match.onDemandAnalyzed) {
      void analyzeMatchOnDemand(match);
    }
  };

  const getActiveCategory = (matchId: string): MarketCategory =>
    matchCategoryTab[matchId] ?? "principal";

  const diag = marketData.diagnostics;
  const apiErrorReason =
    diag.oddsApi?.status === "error"
      ? diag.oddsApi.errorDetail
      : diag.matchesApi?.status === "error"
        ? diag.matchesApi.errorDetail
        : marketData.error;

  return (
    <div className="space-y-3.5">
      {/* Header */}
      <section className="flex items-end justify-between">
        <div>
          <p className="text-xs font-medium tracking-wide text-[#838D9E] uppercase">
            Escáner · {formatLocalDateHeader(marketData.dateKey)} (PET)
          </p>
          <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-[#F3F5F7]">
            {timeTab === "upcoming" ? "Partidos Próximos" : "En vivo / Finalizados"}
          </h1>
        </div>
        <span className="font-num text-xs text-[#8E98A8]">
          {filteredMatches.length} de {activeTimeMatches.length}
        </span>
      </section>

      {/* Pre-Match vs Live/Finished Segmented Filter */}
      <section
        role="tablist"
        aria-label="Estado de los partidos"
        className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#0D1118] p-1 ring-1 ring-[#1D2430]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={timeTab === "upcoming"}
          id="tab-upcoming-prematch"
          onClick={() => {
            setTimeTab("upcoming");
            setLeagueFilter("all");
          }}
          className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
            timeTab === "upcoming"
              ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
              : "text-[#838D9E] hover:text-[#D1D7E0]"
          }`}
        >
          <span>Próximos (Pre-partido)</span>
          <span className="rounded bg-[#090C11]/70 px-1.5 py-0.2 font-num text-[10px]">
            {upcomingMatches.length}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={timeTab === "live_finished"}
          id="tab-live-finished"
          onClick={() => {
            setTimeTab("live_finished");
            setLeagueFilter("all");
            setOnlyDroppingOdds(false);
          }}
          className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
            timeTab === "live_finished"
              ? "bg-[#1D2431] text-[#F3F5F7] ring-1 ring-[#2D384B]"
              : "text-[#838D9E] hover:text-[#D1D7E0]"
          }`}
        >
          <span>En vivo / Finalizados</span>
          <span className="rounded bg-[#090C11]/70 px-1.5 py-0.2 font-num text-[10px]">
            {liveOrFinishedMatches.length}
          </span>
        </button>
      </section>

      {timeTab === "live_finished" && (
        <div className="rounded-xl border border-[#242C3A] bg-[#10151E] px-3 py-2 text-[11px] text-[#9BA4B2]">
          Partidos ya iniciados, a menos de 5 min de comenzar o finalizados. Se excluyen
          automáticamente de <strong className="text-[#D4DCE7]">Tickets del Día</strong>.
        </div>
      )}

      {/* Compact Auto-Refresh Controls + Last Updated PET + Manual Cooldown Button */}
      <section
        id="auto-refresh-bar"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1E2531] bg-[#10151D] px-3 py-2"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            id="matches-manual-refresh-btn"
            onClick={() => void refreshMarketData({ isManual: true })}
            disabled={marketData.loading || !isOnline}
            className={`inline-flex items-center gap-1.5 rounded-lg bg-[#171E2A] px-2.5 py-1 text-[11px] font-semibold ring-1 ring-[#263143] transition-colors hover:bg-[#1E2736] disabled:opacity-55 ${
              manualCooldownRemainingSec > 0 ? "text-[#8E98A8]" : "text-[#E2E7EF]"
            }`}
          >
            <RefreshCw
              className={`h-3 w-3 ${marketData.loading ? "animate-spin text-emerald-400" : "text-emerald-400"}`}
            />
            {marketData.loading ? (
              <span>Actualizando...</span>
            ) : manualCooldownRemainingSec > 0 ? (
              <span className="font-num">{formatCooldownClock(manualCooldownRemainingSec)}</span>
            ) : (
              <span>Actualizar</span>
            )}
          </button>

          <span className="font-num text-[10.5px] text-[#8E98A8]">
            {!isOnline ? (
              <span className="inline-flex items-center gap-1 text-red-300">
                <WifiOff className="h-3 w-3" />
                Sin red
              </span>
            ) : marketData.updatedAt ? (
              `Act. ${formatLocalTime(marketData.updatedAt, settings.timezone)}`
            ) : (
              "Cargando..."
            )}
          </span>
        </div>

        {/* Compact Interval Selector: 15m | 30m (default) | 60m | Manual */}
        <div
          role="group"
          aria-label="Intervalo de auto-actualización"
          className="inline-flex items-center rounded-lg bg-[#0A0E14] p-0.5 ring-1 ring-[#1D2430]"
        >
          {REFRESH_OPTIONS.map((opt) => {
            const active = autoRefreshMinutes === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                id={`refresh-interval-${opt.value}`}
                onClick={() => setAutoRefreshMinutes(opt.value)}
                className={`rounded-md px-2 py-0.5 font-num text-[10px] font-semibold transition-colors ${
                  active
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-[#7A8496] hover:text-[#D1D7E0]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Dropping Odds (>= 5%) Compact Alert Banner */}
      {!marketData.loading && diag.strongDropSelectionCount > 0 && (
        <section
          id="dropping-odds-alert-banner"
          className="flex items-center justify-between gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/12 px-3 py-2.5"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Flame className="h-4 w-4 shrink-0 text-amber-400" />
            <p className="text-xs font-medium text-amber-100 leading-snug">
              <strong className="font-num font-bold text-amber-300">
                {diag.strongDropSelectionCount}{" "}
                {diag.strongDropSelectionCount === 1 ? "cuota cayó" : "cuotas cayeron"} ≥ 5%
              </strong>{" "}
              ahora
            </p>
          </div>
          <button
            type="button"
            id="banner-dropping-odds-btn"
            onClick={() => setOnlyDroppingOdds((v) => !v)}
            className={`shrink-0 inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              onlyDroppingOdds
                ? "bg-amber-400 text-[#090B0E]"
                : "bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/40 hover:bg-amber-500/35"
            }`}
          >
            <TrendingDown className="h-3.5 w-3.5" />
            {onlyDroppingOdds ? "Ver todos" : "Dropping Odds"}
          </button>
        </section>
      )}

      {/* Discreet Backend Diagnostic Strip */}
      <section
        id="matches-diagnostics-bar"
        className="rounded-xl border border-[#1E2531] bg-[#0E131A] px-3 py-2 text-[11px]"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <div className="flex items-center gap-1.5 text-[#C5CCD8]">
            <Activity className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span className="font-num">
              {marketData.loading
                ? "Sincronizando cartelera (America/Lima)..."
                : `${diag.upcomingPreMatchCount} próximos (PET) · ${diag.betanoCount} Betano / ${diag.referenceCount} Ref.${diag.liveOrFinishedCount > 0 ? ` · ${diag.liveOrFinishedCount} en vivo/fin.` : ""}`}
            </span>
          </div>

          {!marketData.loading && (
            <div className="flex items-center gap-1.5 font-num text-[10px] text-[#7F8A9C]">
              {diag.windowExtended24h && (
                <span className="rounded bg-[#171E29] px-1.5 py-0.5 text-[#B4BDCB]">
                  Ventana 24h
                </span>
              )}
              {diag.oddsApi?.remainingQuota && (
                <span>Cuota API: {diag.oddsApi.remainingQuota}</span>
              )}
            </div>
          )}
        </div>

        {diag.lowQuotaAutoDisabled && (
          <div className="mt-1.5 flex items-start gap-1.5 border-t border-[#1C232F] pt-1.5 text-[10.5px] text-amber-300">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="leading-snug">
              Créditos de The Odds API por debajo de 50: modo cambiado automáticamente a{" "}
              <strong>Manual</strong> para cuidar tu plan gratuito.
            </span>
          </div>
        )}

        {apiErrorReason && (
          <div className="mt-1.5 flex items-start gap-1.5 border-t border-[#1C232F] pt-1.5 text-[10.5px] text-amber-300">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="leading-snug">{apiErrorReason}</span>
          </div>
        )}
      </section>

      {/* Search Bar */}
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#6F7A8C]" />
        <input
          id="matches-search-input"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar equipo, liga o copa..."
          className="w-full rounded-xl border border-[#1F2631] bg-[#11151B] py-2.5 pr-3.5 pl-10 text-sm text-[#F3F5F7] placeholder:text-[#667183] outline-none transition-colors focus:border-emerald-500/50"
        />
      </div>

      {/* Sport Priority Tabs + Quick Filters */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              { key: "all", label: "Todos" },
              { key: "football", label: "Fútbol" },
              { key: "basketball", label: "NBA" },
              ...(otherSportCount > 0
                ? [{ key: "other" as const, label: `Otros (${otherSportCount})` }]
                : []),
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              id={`sport-filter-${item.key}`}
              onClick={() => {
                setSportFilter(item.key);
                setLeagueFilter("all");
              }}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                sportFilter === item.key
                  ? "bg-emerald-500 font-semibold text-[#06130D]"
                  : "bg-[#11151B] text-[#9BA4B2] ring-1 ring-[#1F2631] hover:text-[#F3F5F7]"
              }`}
            >
              {item.label}
            </button>
          ))}

          <button
            type="button"
            id="filter-dropping-odds"
            onClick={() => setOnlyDroppingOdds((v) => !v)}
            className={`shrink-0 inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
              onlyDroppingOdds
                ? "bg-amber-400 font-semibold text-[#090B0E]"
                : diag.strongDropMatchCount > 0
                  ? "bg-amber-500/18 text-amber-300 ring-1 ring-amber-500/40 hover:bg-amber-500/25"
                  : "bg-[#11151B] text-[#9BA4B2] ring-1 ring-[#1F2631] hover:text-[#F3F5F7]"
            }`}
          >
            <TrendingDown className="h-3 w-3" />
            Dropping Odds
            {diag.strongDropMatchCount > 0 && (
              <span className="font-num">({diag.strongDropMatchCount})</span>
            )}
          </button>

          <button
            type="button"
            id="filter-with-odds"
            onClick={() => setOnlyWithOdds((v) => !v)}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
              onlyWithOdds
                ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/45"
                : "bg-[#11151B] text-[#9BA4B2] ring-1 ring-[#1F2631] hover:text-[#F3F5F7]"
            }`}
          >
            Con cuotas
          </button>

          <button
            type="button"
            id="filter-betano-only"
            onClick={() => setOnlyBetano((v) => !v)}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
              onlyBetano
                ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/45"
                : "bg-[#11151B] text-[#9BA4B2] ring-1 ring-[#1F2631] hover:text-[#F3F5F7]"
            }`}
          >
            Solo Betano
          </button>

          <button
            type="button"
            id="filter-ev-only"
            onClick={() => setOnlyValue((v) => !v)}
            className={`shrink-0 inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
              onlyValue
                ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/45"
                : "bg-[#11151B] text-[#9BA4B2] ring-1 ring-[#1F2631] hover:text-[#F3F5F7]"
            }`}
          >
            <Sparkles className="h-3 w-3" />
            EV+
          </button>
        </div>

        {/* League Filter Row */}
        {leagues.length > 1 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <Filter className="h-3.5 w-3.5 shrink-0 text-[#667183]" />
            <button
              type="button"
              onClick={() => setLeagueFilter("all")}
              className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                leagueFilter === "all"
                  ? "bg-[#1D2430] text-[#F3F5F7]"
                  : "bg-[#0F1319] text-[#838D9E] hover:text-[#D1D7E0]"
              }`}
            >
              Todas las ligas
            </button>
            {leagues.map((lg) => (
              <button
                key={lg}
                type="button"
                onClick={() => setLeagueFilter(lg)}
                className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  leagueFilter === lg
                    ? "bg-[#1D2430] text-[#F3F5F7]"
                    : "bg-[#0F1319] text-[#838D9E] hover:text-[#D1D7E0]"
                }`}
              >
                {lg}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Floating Slip Shortcut Bar */}
      {slipSelections.length > 0 && (
        <div className="flex items-center justify-between rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5">
          <div className="text-xs">
            <span className="font-semibold text-amber-300">
              {slipSelections.length}{" "}
              {slipSelections.length === 1 ? "selección" : "selecciones"}
            </span>{" "}
            <span className="text-[#D4DCE7]">en tu calculadora</span>
          </div>
          <Link
            href="/tickets#calculadora"
            className="rounded-lg bg-amber-400 px-3 py-1 text-xs font-semibold text-[#090B0E]"
          >
            Calcular
          </Link>
        </div>
      )}

      {/* Matches List Grouped by Priority Sport & League */}
      {marketData.loading ? (
        <div className="space-y-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-2xl bg-[#11151B]" />
          ))}
        </div>
      ) : groupedBySport.length === 0 ? (
        <div className="surface-card rounded-2xl p-6 text-center">
          <p className="text-sm font-medium text-[#D1D7E0]">
            No hay partidos con estos filtros
          </p>
          <p className="mt-1 text-xs text-[#838D9E]">
            {onlyDroppingOdds
              ? "Todavía no se detectan caídas de cuota ≥ 5% en los partidos filtrados."
              : "Prueba limpiando la búsqueda o desactivando algún filtro."}
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {groupedBySport.map((sportGroup) => (
            <section key={sportGroup.sport} className="space-y-3.5">
              <div className="flex items-center justify-between border-b border-[#1C222D] pb-1.5">
                <h2 className="text-xs font-semibold tracking-wider text-[#9BA4B2] uppercase">
                  {sportGroup.label}
                </h2>
                <span className="font-num text-[11px] text-[#6D7788]">
                  {sportGroup.leagues.reduce((acc, l) => acc + l.matches.length, 0)} partidos
                </span>
              </div>

              {sportGroup.leagues.map((leagueGroup) => (
                <div key={leagueGroup.leagueName} className="space-y-2.5">
                  <div className="flex items-center justify-between px-0.5">
                    <h3 className="text-xs font-semibold text-[#E2E7EF]">
                      {leagueGroup.leagueName}
                      {leagueGroup.country && (
                        <span className="ml-1.5 font-normal text-[#6F7A8C]">
                          · {leagueGroup.country}
                        </span>
                      )}
                    </h3>
                  </div>

                  {leagueGroup.matches.map((match) => {
                    const isExpanded = Boolean(expandedMatchIds[match.id]);
                    const isAnalyzing = Boolean(analyzingMatchIds[match.id]);
                    const best = match.bestSelection;
                    const topDrop = match.topDroppingSelection;
                    const activeCat = getActiveCategory(match.id);
                    const displayedSelections =
                      match.sport === "football"
                        ? match.selections.filter((s) => s.category === activeCat)
                        : match.selections;

                    return (
                      <article
                        key={match.id}
                        className={`surface-card overflow-hidden rounded-2xl transition-colors ${
                          match.droppingOddsCount > 0 ? "ring-1 ring-amber-500/45" : ""
                        }`}
                      >
                        {/* Strong Dropping Odds Banner Inside Match Card */}
                        {topDrop?.oddsMovement?.isStrongDrop && (
                          <div className="flex items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/12 px-3.5 py-1.5">
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold tracking-wide text-amber-300 uppercase">
                              <TrendingDown className="h-3 w-3" />
                              Dropping Odds · {topDrop.shortLabel}
                            </span>
                            <span className="font-num text-[10.5px] font-bold text-amber-200">
                              ↓ {topDrop.oddsMovement.deltaPct.toFixed(1)}% ·{" "}
                              {formatOdds(topDrop.oddsMovement.previousOdds)} →{" "}
                              {formatOdds(topDrop.oddsMovement.currentOdds)}
                            </span>
                          </div>
                        )}

                        <div className="p-3.5">
                          {/* Top Row: Day + Peru Time + Odds Source Badge */}
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 font-num text-[11px] text-[#8E98A8]">
                              <Clock className="h-3 w-3 text-[#6E798B]" />
                              <span
                                className={
                                  match.dayLabel === "Hoy"
                                    ? "font-semibold text-[#D4DCE7]"
                                    : "text-amber-300"
                                }
                              >
                                {match.dayLabel}
                              </span>
                              <span className="text-[#4B5565]">·</span>
                              <span>{formatLocalTime(match.commenceTime, settings.timezone)}</span>
                            </div>

                            {!match.isPreMatch ? (
                              <span
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${
                                  match.status === "live"
                                    ? "bg-red-500/18 text-red-300 ring-red-500/40"
                                    : "bg-[#1C2330] text-[#9BA4B2] ring-[#2B3548]"
                                }`}
                              >
                                {match.status === "live"
                                  ? `En vivo${match.rawStatusCode && match.rawStatusCode !== "LIVE" ? ` · ${match.rawStatusCode}` : ""}`
                                  : match.status === "finished"
                                    ? `Finalizado${match.rawStatusCode && match.rawStatusCode !== "FT" ? ` · ${match.rawStatusCode}` : ""}`
                                    : "Cierre <5m"}
                              </span>
                            ) : match.oddsSource === "betano" ? (
                              <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/35">
                                {match.bookmakerLabel.includes("Manual") ? "Betano (Manual)" : "Betano"}
                              </span>
                            ) : match.oddsSource === "reference" ? (
                              <span
                                title={match.bookmakerLabel}
                                className="inline-flex items-center rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300 ring-1 ring-sky-500/30"
                              >
                                Cuota Ref. Mercado
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-amber-500/12 px-2 py-0.5 text-[10px] font-medium text-amber-300 ring-1 ring-amber-500/25">
                                Análisis bajo demanda
                              </span>
                            )}
                          </div>

                          {/* Match Teams & Quick Form */}
                          <div className="mt-2.5 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-semibold text-[#F3F5F7]">
                                {match.homeTeam}
                              </span>
                              {match.stats.home.last5.length > 0 && (
                                <div className="flex items-center gap-1">
                                  {match.stats.home.last5.map((r, i) => (
                                    <FormBadge key={`h-${i}`} result={r} />
                                  ))}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-medium text-[#C5CCD8]">
                                {match.awayTeam}
                              </span>
                              {match.stats.away.last5.length > 0 && (
                                <div className="flex items-center gap-1">
                                  {match.stats.away.last5.map((r, i) => (
                                    <FormBadge key={`a-${i}`} result={r} />
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Best Market Highlight */}
                          {best && (
                            <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-[#0D1117] px-3 py-2 ring-1 ring-[#1B222D]">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-[#171E29] px-1.5 py-0.2 text-[9px] font-medium text-[#9BA4B2]">
                                    {getMarketShortBadge(best.marketType)}
                                  </span>
                                  {best.isSpecialEstimate ? (
                                    <span className="rounded bg-amber-500/16 px-1.5 py-0.2 text-[9px] font-semibold text-amber-300">
                                      Proyección
                                    </span>
                                  ) : best.isValueBet ? (
                                    <span className="rounded bg-emerald-500/18 px-1.5 py-0.2 font-num text-[9px] font-bold text-emerald-300">
                                      EV+ {formatPercent(best.expectedValue, true, true)}
                                    </span>
                                  ) : best.selectionTag === "high_prob" ? (
                                    <span className="rounded bg-sky-500/18 px-1.5 py-0.2 text-[9px] font-semibold text-sky-300">
                                      Alta Prob.
                                    </span>
                                  ) : null}
                                </div>
                                <p className="mt-0.5 truncate text-xs font-semibold text-[#F3F5F7]">
                                  {best.label}
                                </p>
                              </div>

                              <div className="flex shrink-0 items-center gap-2">
                                <div className="text-right font-num">
                                  <span className="block text-[11px] font-semibold text-emerald-400">
                                    {formatPercent(best.estimatedProb, true)}
                                  </span>
                                  <span className="block text-[10px] text-[#7D8799]">
                                    {best.isSpecialEstimate
                                      ? "Cuota mín."
                                      : `Impl. ${formatPercent(best.impliedProb, true)}`}
                                  </span>
                                </div>
                                <span className="inline-flex items-center gap-1 rounded-lg bg-[#171E29] px-2 py-1 font-num text-xs font-bold text-amber-300">
                                  {best.isSpecialEstimate
                                    ? `≥ ${formatOdds(best.minProfitableOdds)}`
                                    : formatOdds(best.odds)}
                                  {best.oddsMovement && !best.oddsMovement.isStrongDrop && (
                                    <OddsMovementIndicator movement={best.oddsMovement} />
                                  )}
                                </span>
                              </div>
                            </div>
                          )}

                          {/* Universal Action Button */}
                          <button
                            type="button"
                            id={`analyze-match-${match.id}`}
                            onClick={() => handleOpenOrAnalyzeMatch(match)}
                            className={`mt-2.5 flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-semibold transition-colors ${
                              !match.hasOdds && !isExpanded
                                ? "bg-emerald-500/16 text-emerald-300 ring-1 ring-emerald-500/35 hover:bg-emerald-500/22"
                                : "bg-[#141A24] text-[#C5CCD8] ring-1 ring-[#1F2735] hover:text-[#F3F5F7]"
                            }`}
                          >
                            <span className="flex items-center gap-1.5">
                              {isAnalyzing ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                              ) : (
                                <Calculator className="h-3.5 w-3.5 text-emerald-400" />
                              )}
                              {isExpanded
                                ? "Ocultar análisis y calculadora"
                                : !match.hasOdds
                                  ? "Analizar y Calcular (Cuota Betano)"
                                  : `Analizar y Calcular (${match.selections.length} mercados)`}
                            </span>
                            {isExpanded ? (
                              <ChevronUp className="h-4 w-4 shrink-0" />
                            ) : (
                              <ChevronDown className="h-4 w-4 shrink-0" />
                            )}
                          </button>
                        </div>

                        {/* Expanded Analysis & Real-Time Betano Calculator Panel */}
                        {isExpanded && (
                          <div className="border-t border-[#1C222D] bg-[#0C1016] p-3.5 space-y-3">
                            {isAnalyzing && (
                              <div className="flex items-center gap-2 rounded-xl bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200 ring-1 ring-emerald-500/25">
                                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                                <span>
                                  Consultando cuotas y predicciones en API-Football... Puedes
                                  ingresar tu cuota de Betano mientras carga.
                                </span>
                              </div>
                            )}

                            {match.predictionAdvice && (
                              <div className="rounded-xl bg-[#111722] px-3 py-2 text-[11px] text-[#C5CCD8] ring-1 ring-[#20293A]">
                                <span className="font-semibold text-emerald-400">
                                  Predicción API-Football:
                                </span>{" "}
                                {match.predictionAdvice}
                              </div>
                            )}

                            {match.sport === "football" && (
                              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                                {FOOTBALL_MARKET_TABS.map((tab) => {
                                  const active = activeCat === tab.key;
                                  const count = match.selections.filter(
                                    (s) => s.category === tab.key
                                  ).length;
                                  return (
                                    <button
                                      key={tab.key}
                                      type="button"
                                      onClick={() =>
                                        setMatchCategoryTab((prev) => ({
                                          ...prev,
                                          [match.id]: tab.key,
                                        }))
                                      }
                                      className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[10.5px] font-semibold transition-colors ${
                                        active
                                          ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/45"
                                          : "bg-[#11161F] text-[#8E98A8] ring-1 ring-[#1E2531] hover:text-[#D4DCE7]"
                                      }`}
                                    >
                                      {tab.label} ({count})
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            <div className="space-y-2.5">
                              {displayedSelections.map((sel) => {
                                const inSlip = slipSelections.some(
                                  (item) => item.selectionId === sel.selectionId
                                );
                                const overrideVal = customOddsOverrides[sel.selectionId];
                                const inputDisplayVal =
                                  overrideVal !== undefined
                                    ? String(overrideVal)
                                    : sel.isSpecialEstimate
                                      ? ""
                                      : String(sel.odds);

                                const rec = computeSingleBetRecommendation(
                                  sel,
                                  activeBalance,
                                  settings.riskProfile,
                                  budget.remainingDailyCap
                                );

                                const verdictColor =
                                  rec.verdict === "value_bet"
                                    ? "bg-emerald-500/18 text-emerald-300"
                                    : rec.verdict === "fair"
                                      ? "bg-sky-500/18 text-sky-300"
                                      : "bg-red-500/18 text-red-300";

                                return (
                                  <div
                                    key={sel.selectionId}
                                    className={`rounded-xl border bg-[#11151B] p-3 space-y-2.5 ${
                                      sel.oddsMovement?.isStrongDrop
                                        ? "border-amber-500/50"
                                        : "border-[#1E2531]"
                                    }`}
                                  >
                                    {/* Selection Header */}
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <span className="text-[10px] text-[#798497]">
                                            {getMarketTypeLabel(sel.marketType)}
                                          </span>
                                          {sel.isSpecialEstimate ? (
                                            <span className="rounded bg-amber-500/16 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
                                              Verificar en Betano
                                            </span>
                                          ) : (
                                            <span
                                              className={`rounded px-1.5 py-0.5 font-num text-[9px] font-bold ${verdictColor}`}
                                            >
                                              {rec.verdictLabel}{" "}
                                              {formatPercent(sel.expectedValue, true, true)}
                                            </span>
                                          )}
                                          {sel.oddsMovement?.isStrongDrop && (
                                            <OddsMovementIndicator movement={sel.oddsMovement} />
                                          )}
                                        </div>
                                        <div className="mt-0.5 flex items-center gap-1.5">
                                          <p className="text-xs font-semibold text-[#F3F5F7]">
                                            {sel.label}
                                          </p>
                                          {sel.oddsMovement &&
                                            !sel.oddsMovement.isStrongDrop && (
                                              <OddsMovementIndicator movement={sel.oddsMovement} />
                                            )}
                                        </div>
                                      </div>

                                      <div className="shrink-0 text-right font-num">
                                        <span className="block text-[10px] text-[#7D8799]">
                                          Prob. est.
                                        </span>
                                        <span className="text-xs font-bold text-emerald-400">
                                          {formatPercent(sel.estimatedProb, true)}
                                        </span>
                                      </div>
                                    </div>

                                    {/* Always-Editable Betano Odd Input + Minimum Profitable Odd */}
                                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0B0F15] px-2.5 py-2 ring-1 ring-[#1D2533]">
                                      <div className="text-[10.5px] leading-tight">
                                        <span className="block text-[#9BA4B2]">
                                          Cuota mín. rentable:
                                        </span>
                                        <span className="font-num font-semibold text-amber-300">
                                          ≥ {formatOdds(sel.minProfitableOdds)}
                                        </span>
                                      </div>

                                      <label className="flex items-center gap-1.5 text-[10.5px] text-[#C5CCD8]">
                                        <Pencil className="h-3 w-3 text-emerald-400" />
                                        <span>Cuota en Betano</span>
                                        <input
                                          type="number"
                                          inputMode="decimal"
                                          step="0.01"
                                          min="1.05"
                                          placeholder={formatOdds(sel.minProfitableOdds)}
                                          value={inputDisplayVal}
                                          onChange={(e) => {
                                            const raw = e.target.value;
                                            const v = Number(raw);
                                            setCustomOdds(
                                              sel.selectionId,
                                              raw === "" || !Number.isFinite(v) ? null : v
                                            );
                                          }}
                                          className="w-18 rounded-md border border-[#2B364A] bg-[#121824] px-2 py-1 text-right font-num text-xs font-bold text-amber-300 outline-none focus:border-emerald-500/70"
                                        />
                                      </label>
                                    </div>

                                    {/* Live Quantitative Kelly Calculation Grid */}
                                    <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-[#0B0F15] p-2 text-center font-num ring-1 ring-[#1A212D]">
                                      <div>
                                        <span className="block text-[9.5px] text-[#7D8799]">
                                          Impl. vs Est.
                                        </span>
                                        <span className="mt-0.5 block text-[11px] font-semibold text-[#E2E7EF]">
                                          {formatPercent(sel.impliedProb, true)} /{" "}
                                          <strong className="text-emerald-400">
                                            {formatPercent(sel.estimatedProb, true)}
                                          </strong>
                                        </span>
                                      </div>
                                      <div className="border-x border-[#1C232F]">
                                        <span className="block text-[9.5px] text-[#7D8799]">
                                          Stake Kelly
                                        </span>
                                        <span
                                          className={`mt-0.5 block text-[11px] font-bold ${
                                            rec.recommendedStake > 0
                                              ? "text-[#F3F5F7]"
                                              : "text-red-300"
                                          }`}
                                        >
                                          {rec.recommendedStake > 0
                                            ? formatMoney(rec.recommendedStake, settings.currency)
                                            : "No apostar"}
                                        </span>
                                      </div>
                                      <div>
                                        <span className="block text-[9.5px] text-[#7D8799]">
                                          Ganancia neta
                                        </span>
                                        <span className="mt-0.5 block text-[11px] font-bold text-emerald-400">
                                          +{formatMoney(rec.netProfit, settings.currency)}
                                        </span>
                                      </div>
                                    </div>

                                    <p className="text-[10px] leading-snug text-[#788396]">
                                      {sel.reasoning}
                                    </p>

                                    {/* Working Action Buttons: + Combinada AND Registrar Apuesta */}
                                    <div className="grid grid-cols-2 gap-2 pt-0.5">
                                      <button
                                        type="button"
                                        disabled={!match.isPreMatch}
                                        onClick={() => toggleSlipSelection(sel)}
                                        className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition-colors disabled:opacity-40 ${
                                          inSlip
                                            ? "bg-amber-400 text-[#090B0E]"
                                            : "bg-[#18202D] text-[#D4DCE7] hover:bg-[#212C3D]"
                                        }`}
                                      >
                                        {!match.isPreMatch ? (
                                          <span>Cerrado pre-partido</span>
                                        ) : inSlip ? (
                                          <>
                                            <Check className="h-3.5 w-3.5" strokeWidth={2.6} />
                                            En combinada
                                          </>
                                        ) : (
                                          <>
                                            <Plus className="h-3.5 w-3.5" strokeWidth={2.4} />
                                            Añadir a Combinada
                                          </>
                                        )}
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() =>
                                          recordCustomBet(
                                            `${match.homeTeam} vs ${match.awayTeam} · ${sel.label}`,
                                            [sel],
                                            rec.fallbackActionStake,
                                            "CUSTOM"
                                          )
                                        }
                                        disabled={rec.fallbackActionStake <= 0}
                                        className="flex items-center justify-center gap-1 rounded-lg bg-emerald-500 py-1.5 text-[11px] font-semibold text-[#06130D] transition-colors hover:bg-emerald-400 disabled:opacity-40"
                                      >
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        Registrar ({formatMoney(rec.fallbackActionStake, settings.currency)})
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
