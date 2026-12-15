"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Filter,
  Pencil,
  Plus,
  Search,
  Sparkles,
} from "lucide-react";
import { useBetStore } from "@/hooks/useBetStore";
import { getSportLabel } from "@/lib/engine/probabilityEngine";
import {
  formatLocalDateHeader,
  formatLocalTime,
  formatOdds,
  formatPercent,
  getMarketShortBadge,
  getMarketTypeLabel,
} from "@/lib/formatters";
import type {
  FormResult,
  MarketCategory,
  MatchWithAnalysis,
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

const FOOTBALL_MARKET_TABS: Array<{ key: MarketCategory; label: string }> = [
  { key: "principal", label: "Principal (1X2 / Doble Op.)" },
  { key: "goals_btts", label: "Goles / BTTS" },
  { key: "specials", label: "Especiales (Córners / Tarj. / Rem.)" },
];

export default function MatchesPage() {
  const {
    settings,
    marketData,
    slipSelections,
    customOddsOverrides,
    toggleSlipSelection,
    setCustomOdds,
  } = useBetStore();

  const [query, setQuery] = useState("");
  const [sportFilter, setSportFilter] = useState<"all" | SportType>("all");
  const [leagueFilter, setLeagueFilter] = useState<string>("all");
  const [onlyBetano, setOnlyBetano] = useState(false);
  const [onlyWithOdds, setOnlyWithOdds] = useState(false);
  const [onlyValue, setOnlyValue] = useState(false);
  const [expandedMatchIds, setExpandedMatchIds] = useState<Record<string, boolean>>({});
  const [matchCategoryTab, setMatchCategoryTab] = useState<Record<string, MarketCategory>>({});

  const otherSportCount = useMemo(
    () => marketData.matches.filter((m) => m.sport === "other").length,
    [marketData.matches]
  );

  const leagues = useMemo(() => {
    const set = new Set<string>();
    marketData.matches.forEach((m) => {
      if (sportFilter === "all") {
        // Keep primary leagues in default league strip without clutter from "other"
        if (m.sport !== "other") set.add(m.league);
      } else if (m.sport === sportFilter) {
        set.add(m.league);
      }
    });
    return Array.from(set);
  }, [marketData.matches, sportFilter]);

  const filteredMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return marketData.matches.filter((match) => {
      if (sportFilter !== "all" && match.sport !== sportFilter) return false;
      if (leagueFilter !== "all" && match.league !== leagueFilter) return false;
      if (onlyBetano && match.oddsSource !== "betano") return false;
      if (onlyWithOdds && !match.hasOdds) return false;
      if (onlyValue && match.valueBetCount === 0) return false;
      if (q) {
        const haystack = `${match.homeTeam} ${match.awayTeam} ${match.league} ${match.leagueCountry}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [
    marketData.matches,
    query,
    sportFilter,
    leagueFilter,
    onlyBetano,
    onlyWithOdds,
    onlyValue,
  ]);

  // Strict sport priority: 1. Football -> 2. Basketball (NBA) -> 3. Other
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

  const toggleExpand = (matchId: string) => {
    setExpandedMatchIds((prev) => ({ ...prev, [matchId]: !prev[matchId] }));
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
    <div className="space-y-4">
      {/* Header */}
      <section className="flex items-end justify-between">
        <div>
          <p className="text-xs font-medium tracking-wide text-[#838D9E] uppercase">
            Escáner · {formatLocalDateHeader(marketData.dateKey)} (PET)
          </p>
          <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-[#F3F5F7]">
            Partidos de Hoy
          </h1>
        </div>
        <span className="font-num text-xs text-[#8E98A8]">
          {filteredMatches.length} de {marketData.matches.length}
        </span>
      </section>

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
                : `${marketData.matches.length} partidos (PET) · ${diag.betanoCount} Betano / ${diag.referenceCount} Ref.`}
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

      {/* Sport Priority Tabs (1. Fútbol -> 2. NBA -> 3. Otros) + Quick Filters */}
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
            Prueba limpiando la búsqueda o desactivando el filtro &ldquo;Solo Betano&rdquo;.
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
                    const best = match.bestSelection;
                    const activeCat = getActiveCategory(match.id);
                    const displayedSelections =
                      match.sport === "football"
                        ? match.selections.filter((s) => s.category === activeCat)
                        : match.selections;

                    return (
                      <article
                        key={match.id}
                        className="surface-card overflow-hidden rounded-2xl transition-colors"
                      >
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

                            {match.oddsSource === "betano" ? (
                              <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/35">
                                Betano
                              </span>
                            ) : match.oddsSource === "reference" ? (
                              <span
                                title={match.bookmakerLabel}
                                className="inline-flex items-center rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300 ring-1 ring-sky-500/30"
                              >
                                Cuota Ref. Mercado
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-[#19202B] px-2 py-0.5 text-[10px] font-medium text-[#7F8A9C]">
                                Sin cuotas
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
                          {match.hasOdds && best && (
                            <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-[#0D1117] px-3 py-2 ring-1 ring-[#1B222D]">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="rounded bg-[#171E29] px-1.5 py-0.2 text-[9px] font-medium text-[#9BA4B2]">
                                    {getMarketShortBadge(best.marketType)}
                                  </span>
                                  {best.isValueBet ? (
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
                                    Impl. {formatPercent(best.impliedProb, true)}
                                  </span>
                                </div>
                                <span className="rounded-lg bg-[#171E29] px-2 py-1 font-num text-xs font-bold text-amber-300">
                                  {formatOdds(best.odds)}
                                </span>
                              </div>
                            </div>
                          )}

                          {/* Expand / Collapse Markets Button */}
                          {match.hasOdds && (
                            <button
                              type="button"
                              onClick={() => toggleExpand(match.id)}
                              className="mt-2.5 flex w-full items-center justify-between rounded-lg px-1 py-1 text-[11px] font-medium text-[#9BA4B2] transition-colors hover:text-[#F3F5F7]"
                            >
                              <span>
                                {isExpanded
                                  ? "Ocultar mercados y estadísticas"
                                  : match.sport === "football"
                                    ? `Ver ${match.selections.length} mercados (1X2, Doble Op., Goles, Córners, Tarjetas, Remates)`
                                    : `Ver ${match.selections.length} cuotas (${match.bookmakerLabel})`}
                              </span>
                              {isExpanded ? (
                                <ChevronUp className="h-4 w-4 shrink-0" />
                              ) : (
                                <ChevronDown className="h-4 w-4 shrink-0" />
                              )}
                            </button>
                          )}
                        </div>

                        {/* Expanded Markets & Football Category Tabs */}
                        {match.hasOdds && isExpanded && (
                          <div className="border-t border-[#1C222D] bg-[#0C1016] p-3.5 space-y-3">
                            {/* Football 3-Category Tab Selector */}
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

                            {/* Quick Stat Row */}
                            {match.statsSource === "no_vig_market" ? (
                              <div className="rounded-xl bg-[#11151B] px-3 py-2 text-[11px] text-[#8E98A8] ring-1 ring-[#1D2430]">
                                Probabilidades derivadas con modelo <strong className="text-[#D4DCE7]">no-vig + Poisson</strong> desde {match.bookmakerLabel}.
                              </div>
                            ) : (
                              <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#11151B] p-2.5 text-center font-num text-[11px] ring-1 ring-[#1D2430]">
                                <div>
                                  <span className="block text-[10px] text-[#7B8698]">
                                    Prom. Local
                                  </span>
                                  <span className="font-semibold text-[#F3F5F7]">
                                    {match.stats.home.avgScored.toFixed(1)} /{" "}
                                    {match.stats.home.avgConceded.toFixed(1)}
                                  </span>
                                </div>
                                <div>
                                  <span className="block text-[10px] text-[#7B8698]">H2H</span>
                                  <span className="font-semibold text-[#F3F5F7]">
                                    {match.stats.h2h.homeWins}-{match.stats.h2h.draws}-
                                    {match.stats.h2h.awayWins}
                                  </span>
                                </div>
                                <div>
                                  <span className="block text-[10px] text-[#7B8698]">
                                    Prom. Visita
                                  </span>
                                  <span className="font-semibold text-[#F3F5F7]">
                                    {match.stats.away.avgScored.toFixed(1)} /{" "}
                                    {match.stats.away.avgConceded.toFixed(1)}
                                  </span>
                                </div>
                              </div>
                            )}

                            {/* Market Cards */}
                            <div className="space-y-2">
                              {displayedSelections.map((sel) => {
                                const inSlip = slipSelections.some(
                                  (item) => item.selectionId === sel.selectionId
                                );
                                const overrideVal = customOddsOverrides[sel.selectionId];

                                return (
                                  <div
                                    key={sel.selectionId}
                                    className="rounded-xl border border-[#1E2531] bg-[#11151B] p-2.5 space-y-2"
                                  >
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <span className="text-[10px] text-[#798497]">
                                            {getMarketTypeLabel(sel.marketType)}
                                          </span>
                                          {sel.isSpecialEstimate ? (
                                            <span className="rounded bg-amber-500/16 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
                                              Mercado Especial (Verificar en Betano)
                                            </span>
                                          ) : sel.isValueBet ? (
                                            <span className="rounded bg-emerald-500/18 px-1.5 py-0.5 font-num text-[9px] font-bold text-emerald-300">
                                              VALUE EV {formatPercent(sel.expectedValue, true, true)}
                                            </span>
                                          ) : sel.selectionTag === "high_prob" ? (
                                            <span className="rounded bg-sky-500/18 px-1.5 py-0.5 text-[9px] font-semibold text-sky-300">
                                              ALTA PROB.
                                            </span>
                                          ) : null}
                                        </div>
                                        <p className="mt-0.5 text-xs font-semibold text-[#F3F5F7]">
                                          {sel.label}
                                        </p>
                                      </div>

                                      <div className="flex shrink-0 items-center gap-2">
                                        <span className="rounded-lg bg-[#171E29] px-2 py-1 font-num text-xs font-bold text-amber-300">
                                          {sel.isSpecialEstimate
                                            ? `≥ ${formatOdds(sel.minProfitableOdds)}`
                                            : formatOdds(sel.odds)}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => toggleSlipSelection(sel)}
                                          aria-label={
                                            inSlip
                                              ? "Quitar de la calculadora"
                                              : "Añadir a la calculadora"
                                          }
                                          className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                                            inSlip
                                              ? "bg-emerald-500 text-[#06130D]"
                                              : "bg-[#1B222E] text-[#C5CCD8] hover:bg-[#252F40]"
                                          }`}
                                        >
                                          {inSlip ? (
                                            <Check className="h-3.5 w-3.5" strokeWidth={2.6} />
                                          ) : (
                                            <Plus className="h-3.5 w-3.5" strokeWidth={2.4} />
                                          )}
                                        </button>
                                      </div>
                                    </div>

                                    {/* Special Market Minimum Profitable Odds + Editable Betano Odds Input */}
                                    {(sel.isSpecialEstimate || sel.hasCustomOddsOverride) && (
                                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0B0F15] px-2.5 py-1.5 ring-1 ring-[#1D2533]">
                                        <span className="text-[10.5px] text-amber-200/90">
                                          Entrar en Betano si paga{" "}
                                          <strong className="font-num text-amber-300">
                                            ≥ {formatOdds(sel.minProfitableOdds)}
                                          </strong>
                                        </span>
                                        <label className="flex items-center gap-1.5 text-[10px] text-[#8E98A8]">
                                          <Pencil className="h-3 w-3 text-emerald-400" />
                                          <span>Cuota Betano:</span>
                                          <input
                                            type="number"
                                            inputMode="decimal"
                                            step="0.01"
                                            min="1.05"
                                            placeholder={formatOdds(sel.minProfitableOdds)}
                                            value={overrideVal ?? ""}
                                            onChange={(e) => {
                                              const v = Number(e.target.value);
                                              setCustomOdds(
                                                sel.selectionId,
                                                e.target.value === "" || !Number.isFinite(v)
                                                  ? null
                                                  : v
                                              );
                                            }}
                                            className="w-16 rounded border border-[#283244] bg-[#111722] px-1.5 py-0.5 text-right font-num text-[11px] font-semibold text-[#F3F5F7] outline-none focus:border-emerald-500/60"
                                          />
                                        </label>
                                      </div>
                                    )}

                                    <div className="flex items-center justify-between border-t border-[#1A202B] pt-1.5 font-num text-[11px]">
                                      <span className="text-[#9BA4B2]">
                                        Prob. real:{" "}
                                        <strong className="text-emerald-400">
                                          {formatPercent(sel.estimatedProb, true)}
                                        </strong>
                                      </span>
                                      <span className="text-[#7E899B]">
                                        {sel.isSpecialEstimate
                                          ? sel.statProjection || "Proyección Poisson"
                                          : `Impl. ${formatPercent(sel.impliedProb, true)}`}
                                      </span>
                                      {!sel.isSpecialEstimate && (
                                        <span
                                          className={
                                            sel.edge >= 0 ? "text-emerald-400" : "text-[#7E899B]"
                                          }
                                        >
                                          Edge {formatPercent(sel.edge, true, true)}
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-[10px] leading-snug text-[#788396]">
                                      {sel.reasoning}
                                    </p>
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
