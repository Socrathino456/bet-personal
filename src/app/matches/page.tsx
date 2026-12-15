"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Filter,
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
  getMarketTypeLabel,
} from "@/lib/formatters";
import type { FormResult, MatchWithAnalysis, SportType } from "@/types/betting";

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

export default function MatchesPage() {
  const {
    settings,
    marketData,
    slipSelections,
    toggleSlipSelection,
  } = useBetStore();

  const [query, setQuery] = useState("");
  const [sportFilter, setSportFilter] = useState<"all" | SportType>("all");
  const [leagueFilter, setLeagueFilter] = useState<string>("all");
  const [onlyBetano, setOnlyBetano] = useState(false);
  const [onlyValue, setOnlyValue] = useState(false);
  const [expandedMatchIds, setExpandedMatchIds] = useState<Record<string, boolean>>({});

  const leagues = useMemo(() => {
    const set = new Set<string>();
    marketData.matches.forEach((m) => {
      if (sportFilter === "all" || m.sport === sportFilter) {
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
      if (onlyBetano && !match.availableOnBetano) return false;
      if (onlyValue && match.valueBetCount === 0) return false;
      if (q) {
        const haystack = `${match.homeTeam} ${match.awayTeam} ${match.league} ${match.leagueCountry}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [marketData.matches, query, sportFilter, leagueFilter, onlyBetano, onlyValue]);

  // Group by Sport -> League
  const groupedBySport = useMemo(() => {
    const sportOrder: SportType[] = ["football", "basketball"];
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

  return (
    <div className="space-y-4">
      {/* Header */}
      <section className="flex items-end justify-between">
        <div>
          <p className="text-xs font-medium tracking-wide text-[#838D9E] uppercase">
            Escáner · {formatLocalDateHeader(marketData.dateKey)}
          </p>
          <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-[#F3F5F7]">
            Partidos de Hoy
          </h1>
        </div>
        <span className="font-num text-xs text-[#8E98A8]">
          {filteredMatches.length} de {marketData.matches.length}
        </span>
      </section>

      {/* Search Bar */}
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#6F7A8C]" />
        <input
          id="matches-search-input"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar equipo, liga o país..."
          className="w-full rounded-xl border border-[#1F2631] bg-[#11151B] py-2.5 pr-3.5 pl-10 text-sm text-[#F3F5F7] placeholder:text-[#667183] outline-none transition-colors focus:border-emerald-500/50"
        />
      </div>

      {/* Sport & Quick Availability Filters */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              { key: "all", label: "Todos" },
              { key: "football", label: "Fútbol" },
              { key: "basketball", label: "NBA" },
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
                  ? "bg-emerald-500 text-[#06130D] font-semibold"
                  : "bg-[#11151B] text-[#9BA4B2] ring-1 ring-[#1F2631] hover:text-[#F3F5F7]"
              }`}
            >
              {item.label}
            </button>
          ))}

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

      {/* Floating Slip Shortcut Bar when selections are active */}
      {slipSelections.length > 0 && (
        <div className="flex items-center justify-between rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5">
          <div className="text-xs">
            <span className="font-semibold text-amber-300">
              {slipSelections.length} {slipSelections.length === 1 ? "selección" : "selecciones"}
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

      {/* Matches List Grouped by Sport & League */}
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
            Prueba limpiando la búsqueda o desactivando el filtro de liga.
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

                    return (
                      <article
                        key={match.id}
                        className="surface-card overflow-hidden rounded-2xl transition-colors"
                      >
                        <div className="p-3.5">
                          {/* Top Row: Time + Betano Availability Badge */}
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 font-num text-[11px] text-[#8E98A8]">
                              <Clock className="h-3 w-3 text-[#6E798B]" />
                              <span>{formatLocalTime(match.commenceTime, settings.timezone)}</span>
                              <span className="text-[#4B5565]">·</span>
                              <span className="capitalize">
                                {match.status === "scheduled"
                                  ? "Programado"
                                  : match.status === "live"
                                    ? "En vivo"
                                    : "Finalizado"}
                              </span>
                            </div>

                            {match.availableOnBetano ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/14 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                                Disponible en Betano
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-[#19202B] px-2 py-0.5 text-[10px] font-medium text-[#7F8A9C]">
                                No listado en Betano
                              </span>
                            )}
                          </div>

                          {/* Match Teams & Quick Form */}
                          <div className="mt-2.5 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-semibold text-[#F3F5F7]">
                                {match.homeTeam}
                              </span>
                              <div className="flex items-center gap-1">
                                {match.stats.home.last5.map((r, i) => (
                                  <FormBadge key={`h-${i}`} result={r} />
                                ))}
                              </div>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-medium text-[#C5CCD8]">
                                {match.awayTeam}
                              </span>
                              <div className="flex items-center gap-1">
                                {match.stats.away.last5.map((r, i) => (
                                  <FormBadge key={`a-${i}`} result={r} />
                                ))}
                              </div>
                            </div>
                          </div>

                          {/* Best Market Highlight (if on Betano) */}
                          {match.availableOnBetano && best && (
                            <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-[#0D1117] px-3 py-2 ring-1 ring-[#1B222D]">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[10px] font-medium text-[#7F8A9C]">
                                    Mejor probabilidad
                                  </span>
                                  {best.isValueBet && (
                                    <span className="rounded bg-emerald-500/18 px-1.5 py-0.2 font-num text-[9px] font-bold text-emerald-300">
                                      EV+ {formatPercent(best.expectedValue, true, true)}
                                    </span>
                                  )}
                                </div>
                                <p className="truncate text-xs font-semibold text-[#F3F5F7]">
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
                          {match.availableOnBetano && (
                            <button
                              type="button"
                              onClick={() => toggleExpand(match.id)}
                              className="mt-2.5 flex w-full items-center justify-between rounded-lg px-1 py-1 text-[11px] font-medium text-[#9BA4B2] transition-colors hover:text-[#F3F5F7]"
                            >
                              <span>
                                {isExpanded
                                  ? "Ocultar cuotas y análisis"
                                  : `Ver ${match.selections.length} cuotas de Betano ordenadas por probabilidad`}
                              </span>
                              {isExpanded ? (
                                <ChevronUp className="h-4 w-4" />
                              ) : (
                                <ChevronDown className="h-4 w-4" />
                              )}
                            </button>
                          )}
                        </div>

                        {/* Expanded Markets & Statistical Context */}
                        {match.availableOnBetano && isExpanded && (
                          <div className="border-t border-[#1C222D] bg-[#0C1016] p-3.5 space-y-3">
                            {/* Quick Stat Row */}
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

                            {/* All Betano Markets sorted by Probability */}
                            <div className="space-y-2">
                              {match.selections.map((sel) => {
                                const inSlip = slipSelections.some(
                                  (item) => item.selectionId === sel.selectionId
                                );

                                return (
                                  <div
                                    key={sel.selectionId}
                                    className="rounded-xl border border-[#1E2531] bg-[#11151B] p-2.5"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="min-w-0">
                                        <div className="flex items-center gap-1.5">
                                          <span className="text-[10px] text-[#798497]">
                                            {getMarketTypeLabel(sel.marketType)}
                                          </span>
                                          {sel.isValueBet && (
                                            <span className="rounded bg-emerald-500/18 px-1.5 py-0.5 font-num text-[9px] font-bold text-emerald-300">
                                              VALUE EV {formatPercent(sel.expectedValue, true, true)}
                                            </span>
                                          )}
                                        </div>
                                        <p className="mt-0.5 text-xs font-semibold text-[#F3F5F7]">
                                          {sel.label}
                                        </p>
                                      </div>

                                      <div className="flex shrink-0 items-center gap-2">
                                        <span className="rounded-lg bg-[#171E29] px-2 py-1 font-num text-xs font-bold text-amber-300">
                                          {formatOdds(sel.odds)}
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

                                    <div className="mt-2 flex items-center justify-between border-t border-[#1A202B] pt-1.5 font-num text-[11px]">
                                      <span className="text-[#9BA4B2]">
                                        Real:{" "}
                                        <strong className="text-emerald-400">
                                          {formatPercent(sel.estimatedProb, true)}
                                        </strong>
                                      </span>
                                      <span className="text-[#7E899B]">
                                        Betano: {formatPercent(sel.impliedProb, true)}
                                      </span>
                                      <span
                                        className={
                                          sel.edge >= 0 ? "text-emerald-400" : "text-[#7E899B]"
                                        }
                                      >
                                        Edge {formatPercent(sel.edge, true, true)}
                                      </span>
                                    </div>
                                    <p className="mt-1 text-[10px] leading-snug text-[#788396]">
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
