"use client";

import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Layers,
  Pencil,
  Plus,
  Shield,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useBetStore } from "@/hooks/useBetStore";
import {
  calculateParlayMetrics,
  generateDailyTickets,
} from "@/lib/engine/ticketBuilder";
import {
  formatLocalTime,
  formatMoney,
  formatOdds,
  formatPercent,
  getMarketShortBadge,
} from "@/lib/formatters";
import type { EvaluatedSelection, GeneratedTicket } from "@/types/betting";

export default function TicketsPage() {
  const {
    hydrated,
    nowMs,
    settings,
    activeBalance,
    budget,
    dailyStatus,
    marketData,
    slipSelections,
    customOddsOverrides,
    toggleIncludeReferenceOdds,
    toggleNoRepeatMatches,
    setCustomOdds,
    recordTicketBet,
    recordCustomBet,
    toggleSlipSelection,
    loadSelectionsIntoSlip,
    clearSlip,
  } = useBetStore();

  const [customStakeInput, setCustomStakeInput] = useState<string>("");
  const [showAddPicker, setShowAddPicker] = useState(false);

  const generation = useMemo(
    () =>
      generateDailyTickets(
        marketData.matches,
        activeBalance,
        settings.riskProfile,
        dailyStatus.stakedToday,
        {
          includeReferenceOdds: settings.includeReferenceOdds,
          noRepeatMatches: settings.noRepeatMatches,
          nowMs: nowMs > 0 ? nowMs : undefined,
        }
      ),
    [
      marketData.matches,
      activeBalance,
      settings.riskProfile,
      dailyStatus.stakedToday,
      settings.includeReferenceOdds,
      settings.noRepeatMatches,
      nowMs,
    ]
  );

  const allEligibleSelections = useMemo(
    () =>
      marketData.matches
        .filter(
          (m) =>
            m.isPreMatch &&
            (m.onDemandAnalyzed ||
              (m.sport !== "other" &&
                (settings.includeReferenceOdds ? m.hasOdds : m.oddsSource === "betano")))
        )
        .flatMap((m) => m.selections)
        .sort((a, b) => {
          if (Boolean(a.hasCustomOddsOverride) !== Boolean(b.hasCustomOddsOverride)) {
            return a.hasCustomOddsOverride ? -1 : 1;
          }
          if (a.isSpecialEstimate !== b.isSpecialEstimate) {
            return a.isSpecialEstimate ? 1 : -1;
          }
          return b.estimatedProb - a.estimatedProb || b.expectedValue - a.expectedValue;
        }),
    [marketData.matches, settings.includeReferenceOdds]
  );

  const effectiveCustomStake = useMemo(() => {
    const parsed = Number(customStakeInput.replace(",", "."));
    if (customStakeInput.trim() !== "" && Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
    return Math.max(1, budget.baseUnit);
  }, [customStakeInput, budget.baseUnit]);

  const parlayCalc = useMemo(
    () => calculateParlayMetrics(slipSelections, effectiveCustomStake),
    [slipSelections, effectiveCustomStake]
  );

  const handleRegisterCustomParlay = () => {
    if (slipSelections.length === 0 || parlayCalc.stake <= 0) return;
    const title =
      slipSelections.length === 1
        ? `Personalizada · ${slipSelections[0].label}`
        : `Combinada (${slipSelections.length} sel.)`;
    recordCustomBet(title, slipSelections, parlayCalc.stake, "CUSTOM");
    clearSlip();
  };

  const renderTicketBadge = (ticket: GeneratedTicket) => {
    if (ticket.code === "A") {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
          <Shield className="h-3 w-3" />
          Ticket A
        </span>
      );
    }
    if (ticket.code === "B") {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
          <Layers className="h-3 w-3" />
          Ticket B
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
        <Sparkles className="h-3 w-3" />
        Ticket C
      </span>
    );
  };

  const renderSelectionBadges = (sel: EvaluatedSelection) => (
    <>
      <span className="shrink-0 rounded bg-[#18202C] px-1.5 py-0.5 text-[9px] font-medium text-[#B8C1CF]">
        {getMarketShortBadge(sel.marketType)}
      </span>
      {sel.isRepeatedBanker && (
        <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-bold text-amber-300 ring-1 ring-amber-500/40">
          Banker ≥80% (Repetida)
        </span>
      )}
      {sel.isSpecialEstimate ? (
        <span className="shrink-0 rounded bg-amber-500/16 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
          Verificar en Betano
        </span>
      ) : sel.oddsSource === "betano" ? (
        <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
          {sel.hasCustomOddsOverride ? "Betano (Editada)" : "Betano"}
        </span>
      ) : (
        <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-sky-300">
          Ref. Mercado
        </span>
      )}
      {sel.oddsMovement?.isStrongDrop ? (
        <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 font-num text-[9px] font-bold text-amber-300">
          ↓ {sel.oddsMovement.deltaPct.toFixed(1)}%
        </span>
      ) : sel.oddsMovement && sel.oddsMovement.direction !== "flat" ? (
        <span
          className={`shrink-0 font-num text-[10px] font-bold ${
            sel.oddsMovement.direction === "down" ? "text-amber-300" : "text-sky-300"
          }`}
        >
          {sel.oddsMovement.direction === "down" ? "↓" : "↑"}
        </span>
      ) : null}
    </>
  );

  return (
    <div className="space-y-4">
      {/* Header */}
      <section className="space-y-2">
        <div className="flex items-end justify-between">
          <div>
            <p className="text-xs font-medium tracking-wide text-[#838D9E] uppercase">
              Solo pre-partido (&gt;5 min) · {budget.riskConfig.label}
            </p>
            <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-[#F3F5F7]">
              Tickets del Día
            </h1>
            {marketData.updatedAt && (
              <p className="mt-0.5 font-num text-[10.5px] text-[#7E899B]">
                Act. {formatLocalTime(marketData.updatedAt, settings.timezone)}
                {marketData.diagnostics.windowExtended24h ? " · Ventana 24h activa" : ""}
              </p>
            )}
          </div>
          <div className="text-right">
            <span className="block text-[10px] text-[#7E899B]">Tope diario restante</span>
            <span className="font-num text-sm font-semibold text-emerald-400">
              {hydrated ? formatMoney(budget.remainingDailyCap, settings.currency) : "—"}
            </span>
          </div>
        </div>

        {/* Discreet Diversification Status Badge */}
        {!marketData.loading && generation.tickets.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {generation.repeatedMatchCount === 0 ? (
              <span
                id="diversification-status-badge"
                className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[10.5px] font-medium text-emerald-300 ring-1 ring-emerald-500/30"
              >
                <Shield className="h-3 w-3 shrink-0" />
                Tickets independientes · 0 repetidos
              </span>
            ) : (
              <span
                id="diversification-status-badge"
                className="inline-flex items-center gap-1 rounded-full bg-amber-500/14 px-2.5 py-0.5 text-[10.5px] font-medium text-amber-300 ring-1 ring-amber-500/35"
              >
                <Shield className="h-3 w-3 shrink-0" />
                1 Banker ≥80% repetida
                {generation.repeatedMatchExposurePct !== null
                  ? ` · Exp. ${generation.repeatedMatchExposurePct}% (máx. 4%)`
                  : ""}
              </span>
            )}
          </div>
        )}
      </section>

      {/* Odds Source & Strict Diversification Controls */}
      <section className="surface-card rounded-2xl p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[#9BA4B2]">
            Próximos elegibles ({generation.betanoMatchCount} Betano · {generation.referenceMatchCount} Ref.)
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#0B0F15] p-1 ring-1 ring-[#1C232E]">
          <button
            type="button"
            id="odds-mode-include-ref"
            onClick={() => toggleIncludeReferenceOdds(true)}
            className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
              settings.includeReferenceOdds
                ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
                : "text-[#838D9E] hover:text-[#D1D7E0]"
            }`}
          >
            Incluir cuotas de referencia
          </button>
          <button
            type="button"
            id="odds-mode-betano-only"
            onClick={() => toggleIncludeReferenceOdds(false)}
            className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
              !settings.includeReferenceOdds
                ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40"
                : "text-[#838D9E] hover:text-[#D1D7E0]"
            }`}
          >
            Solo Betano directo
          </button>
        </div>

        {/* Default-ON Strict Match Diversification Toggle */}
        <div className="flex items-center justify-between gap-3 border-t border-[#1A212C] pt-2.5">
          <div className="min-w-0">
            <span className="block text-xs font-semibold text-[#E5E9F0]">
              No repetir partidos entre tickets
            </span>
            <span className="block text-[10.5px] leading-snug text-[#7E899B]">
              {settings.noRepeatMatches
                ? "Cada ticket usa partidos 100% independientes (sin correlación)."
                : "Permite máx. 1 Banker ≥80% de baja varianza (tope 4% bankroll)."}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.noRepeatMatches}
            id="toggle-no-repeat-matches"
            onClick={() => toggleNoRepeatMatches()}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
              settings.noRepeatMatches
                ? "bg-emerald-500"
                : "bg-[#263042]"
            }`}
          >
            <span className="sr-only">No repetir partidos entre tickets</span>
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-[#090B0E] shadow transition-transform ${
                settings.noRepeatMatches ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>
      </section>

      {/* Bankroll Allocation Bar */}
      <section className="surface-card rounded-2xl p-3.5">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div>
            <span className="block text-[10px] text-[#838D9E]">Saldo activo</span>
            <span className="mt-0.5 block font-num text-xs font-semibold text-[#F3F5F7]">
              {hydrated ? formatMoney(activeBalance, settings.currency) : "—"}
            </span>
          </div>
          <div className="border-x border-[#1E2531]">
            <span className="block text-[10px] text-[#838D9E]">Stake sugerido total</span>
            <span className="mt-0.5 block font-num text-xs font-semibold text-amber-300">
              {hydrated
                ? formatMoney(generation.totalAllocatedStake, settings.currency)
                : "—"}
            </span>
          </div>
          <div>
            <span className="block text-[10px] text-[#838D9E]">Unidad base (1u)</span>
            <span className="mt-0.5 block font-num text-xs font-semibold text-emerald-400">
              {hydrated ? formatMoney(budget.baseUnit, settings.currency) : "—"}
            </span>
          </div>
        </div>
      </section>

      {/* Stop-Loss Warning */}
      {dailyStatus.stopLossHit && (
        <div className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <p className="leading-snug">
            Has alcanzado tu Stop-Loss diario. Los tickets se muestran solo como referencia; te
            recomendamos operar únicamente en Modo Simulación hasta mañana.
          </p>
        </div>
      )}

      {/* High-Prob Fallback Info Banner */}
      {!marketData.loading && generation.tickets.length > 0 && generation.usedHighProbFallback && (
        <div className="rounded-xl border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
          Mercado eficiente en este corte: los tickets combinan selecciones de{" "}
          <strong className="font-semibold text-sky-100">Alta Probabilidad</strong> y mercados
          especiales proyectados (no-vig + Poisson).
        </div>
      )}

      {/* Generated Diverse Tickets */}
      {marketData.loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-52 animate-pulse rounded-2xl bg-[#11151B]" />
          ))}
        </div>
      ) : generation.tickets.length === 0 ? (
        <div className="surface-card rounded-2xl p-6 text-center space-y-2.5">
          <p className="text-sm font-medium text-[#D1D7E0]">
            No hay partidos elegibles para generar tickets
          </p>
          {!settings.includeReferenceOdds && generation.referenceMatchCount > 0 ? (
            <>
              <p className="text-xs text-[#838D9E]">
                Betano directo no tiene eventos listados ahora mismo, pero hay{" "}
                <strong className="text-[#E2E7EF]">
                  {generation.referenceMatchCount} partidos
                </strong>{" "}
                con cuota de referencia de mercado.
              </p>
              <button
                type="button"
                onClick={() => toggleIncludeReferenceOdds(true)}
                className="inline-flex items-center justify-center rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-[#06130D]"
              >
                Activar cuotas de referencia
              </button>
            </>
          ) : (
            <p className="text-xs text-[#838D9E]">
              Verifica que tu saldo sea mayor a 0 o revisa el diagnóstico en la pestaña Partidos.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {generation.tickets.map((ticket) => (
            <article key={ticket.id} className="surface-card rounded-2xl p-4 space-y-3.5">
              {/* Ticket Header */}
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {renderTicketBadge(ticket)}
                    {ticket.tagLabel && (
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                          ticket.tagLabel.includes("Especial")
                            ? "bg-amber-500/15 text-amber-300"
                            : ticket.fallbackMode
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-emerald-500/15 text-emerald-300"
                        }`}
                      >
                        {ticket.tagLabel}
                      </span>
                    )}
                    <span className="font-num text-[11px] font-medium text-[#8E98A8]">
                      Conf. {ticket.confidencePct}%
                    </span>
                  </div>
                  <h2 className="mt-1.5 text-[15px] font-semibold text-[#F3F5F7]">
                    {ticket.title}
                  </h2>
                  <p className="text-xs text-[#8E98A8]">{ticket.subtitle}</p>
                </div>

                <div className="shrink-0 rounded-xl bg-[#0D1117] px-2.5 py-1.5 text-right ring-1 ring-[#1D2430]">
                  <span className="block text-[10px] text-[#7D8799]">
                    {ticket.type === "safe_singles" ? "Cuota prom." : "Cuota total"}
                  </span>
                  <span className="font-num text-base font-bold text-amber-300">
                    {formatOdds(ticket.combinedOdds)}
                  </span>
                </div>
              </div>

              {/* Selections List */}
              <div className="space-y-2">
                {ticket.type === "safe_singles" && ticket.singleAllocations
                  ? ticket.singleAllocations.map((alloc) => (
                      <div
                        key={alloc.selection.selectionId}
                        className="rounded-xl bg-[#0D1117] p-2.5 ring-1 ring-[#1B222D]"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="truncate text-xs font-semibold text-[#F3F5F7]">
                                {alloc.selection.label}
                              </p>
                              {renderSelectionBadges(alloc.selection)}
                            </div>
                            <p className="mt-0.5 truncate text-[11px] text-[#838D9E]">
                              {alloc.selection.matchLabel} · {alloc.selection.dayLabel}{" "}
                              {formatLocalTime(alloc.selection.commenceTime, settings.timezone)}
                            </p>
                          </div>
                          <span className="shrink-0 rounded bg-[#171E29] px-1.5 py-0.5 font-num text-xs font-bold text-amber-300">
                            {formatOdds(alloc.selection.odds)}
                          </span>
                        </div>
                        <div className="mt-2 flex items-center justify-between border-t border-[#181E28] pt-1.5 font-num text-[11px]">
                          <span className="text-[#8E98A8]">
                            Prob. {formatPercent(alloc.selection.estimatedProb, true)}
                          </span>
                          <span className="text-[#D4DCE7]">
                            Apostar:{" "}
                            <strong>{formatMoney(alloc.stake, settings.currency)}</strong>
                          </span>
                          <span className="text-emerald-400">
                            +{formatMoney(alloc.netProfit, settings.currency)}
                          </span>
                        </div>
                      </div>
                    ))
                  : ticket.selections.map((sel) => (
                      <div
                        key={sel.selectionId}
                        className="rounded-xl bg-[#0D1117] px-3 py-2.5 ring-1 ring-[#1B222D] space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="truncate text-xs font-semibold text-[#F3F5F7]">
                                {sel.label}
                              </p>
                              {renderSelectionBadges(sel)}
                              {sel.isValueBet && (
                                <span className="shrink-0 rounded bg-emerald-500/18 px-1 py-0.2 font-num text-[9px] font-bold text-emerald-300">
                                  EV+
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 truncate text-[11px] text-[#838D9E]">
                              {sel.matchLabel} · {sel.dayLabel}{" "}
                              {formatLocalTime(sel.commenceTime, settings.timezone)}
                            </p>
                          </div>
                          <div className="shrink-0 text-right font-num">
                            <span className="block text-xs font-bold text-amber-300">
                              {sel.isSpecialEstimate
                                ? `≥ ${formatOdds(sel.minProfitableOdds)}`
                                : formatOdds(sel.odds)}
                            </span>
                            <span className="block text-[10px] text-emerald-400">
                              {formatPercent(sel.estimatedProb, true)}
                            </span>
                          </div>
                        </div>

                        {/* Inline Editable Betano Odd when Ticket uses a Special Estimate */}
                        {(sel.isSpecialEstimate || sel.hasCustomOddsOverride) && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#090C11] px-2.5 py-1.5 ring-1 ring-[#1F2736]">
                            <span className="text-[10.5px] text-amber-200">
                              Entrar en Betano si paga{" "}
                              <strong className="font-num text-amber-300">
                                ≥ {formatOdds(sel.minProfitableOdds)}
                              </strong>
                            </span>
                            <label className="flex items-center gap-1.5 text-[10px] text-[#9BA4B2]">
                              <Pencil className="h-3 w-3 text-emerald-400" />
                              <span>Tu cuota:</span>
                              <input
                                type="number"
                                inputMode="decimal"
                                step="0.01"
                                min="1.05"
                                placeholder={formatOdds(sel.minProfitableOdds)}
                                value={customOddsOverrides[sel.selectionId] ?? ""}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  setCustomOdds(
                                    sel.selectionId,
                                    e.target.value === "" || !Number.isFinite(v) ? null : v
                                  );
                                }}
                                className="w-16 rounded border border-[#2A3447] bg-[#121824] px-1.5 py-0.5 text-right font-num text-[11px] font-semibold text-[#F3F5F7] outline-none focus:border-emerald-500/60"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    ))}
              </div>

              {/* Financial Summary Row */}
              <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#0D1117] p-2.5 text-center ring-1 ring-[#1C232E]">
                <div>
                  <span className="block text-[10px] text-[#7E899B]">Monto exacto</span>
                  <span className="mt-0.5 block font-num text-xs font-bold text-[#F3F5F7]">
                    {formatMoney(ticket.stake, settings.currency)}
                  </span>
                </div>
                <div className="border-x border-[#1C232E]">
                  <span className="block text-[10px] text-[#7E899B]">Ganancia neta</span>
                  <span className="mt-0.5 block font-num text-xs font-bold text-emerald-400">
                    +{formatMoney(ticket.netProfit, settings.currency)}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] text-[#7E899B]">EV / Bankroll</span>
                  <span
                    className={`mt-0.5 block font-num text-xs font-semibold ${
                      ticket.expectedValuePct >= 0 ? "text-emerald-300" : "text-[#9BA4B2]"
                    }`}
                  >
                    {ticket.expectedValuePct >= 0 ? "+" : ""}
                    {ticket.expectedValuePct.toFixed(1)}% · {ticket.kellyFractionUsed}%
                  </span>
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-[#838D9E]">{ticket.rationale}</p>

              {/* Action Buttons */}
              <div className="flex gap-2">
                <button
                  type="button"
                  id={`register-ticket-${ticket.code.toLowerCase()}-btn`}
                  onClick={() => recordTicketBet(ticket)}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 py-2.5 text-xs font-semibold text-[#06130D] transition-colors hover:bg-emerald-400 active:scale-[0.99]"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Registrar apuesta
                </button>
                <button
                  type="button"
                  onClick={() => loadSelectionsIntoSlip(ticket.selections)}
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-[#263040] bg-[#141A23] px-3 py-2.5 text-xs font-medium text-[#D1D7E0] transition-colors hover:bg-[#1C2431]"
                >
                  <Calculator className="h-3.5 w-3.5 text-amber-300" />
                  Editar
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Quick Parlay Calculator */}
      <section id="calculadora" className="surface-card rounded-2xl p-4 space-y-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Calculator className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-[#F3F5F7]">
              Calculadora Rápida de Combinadas
            </h2>
          </div>
          {slipSelections.length > 0 && (
            <button
              type="button"
              onClick={clearSlip}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8E98A8] hover:text-red-300"
            >
              <Trash2 className="h-3 w-3" />
              Limpiar
            </button>
          )}
        </div>

        <p className="text-xs text-[#838D9E]">
          Añade o quita selecciones (o edita la cuota exacta de Betano en mercados especiales)
          para recalcular cuota total, EV y ganancia neta al instante.
        </p>

        {/* Active Selections in Calculator */}
        {slipSelections.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#263040] bg-[#0C1016] p-4 text-center">
            <p className="text-xs text-[#8E98A8]">
              Aún no has agregado selecciones a tu combinada.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {slipSelections.map((sel) => (
              <div
                key={sel.selectionId}
                className="rounded-xl bg-[#0D1117] px-3 py-2 ring-1 ring-[#1D2430] space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-xs font-semibold text-[#F3F5F7]">
                        {sel.label}
                      </p>
                      {renderSelectionBadges(sel)}
                    </div>
                    <p className="truncate text-[10px] text-[#838D9E]">{sel.matchLabel}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-num text-xs font-bold text-amber-300">
                      {formatOdds(sel.odds)}
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleSlipSelection(sel)}
                      aria-label="Quitar selección"
                      className="flex h-6 w-6 items-center justify-center rounded-md bg-[#181F2A] text-[#9BA4B2] hover:text-red-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {(sel.isSpecialEstimate || sel.hasCustomOddsOverride) && (
                  <div className="flex items-center justify-between gap-2 border-t border-[#181F2A] pt-1.5 text-[10px] text-[#8E98A8]">
                    <span>Mín. rentable: ≥ {formatOdds(sel.minProfitableOdds)}</span>
                    <label className="flex items-center gap-1">
                      <span>Cuota Betano:</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min="1.05"
                        placeholder={formatOdds(sel.minProfitableOdds)}
                        value={customOddsOverrides[sel.selectionId] ?? ""}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setCustomOdds(
                            sel.selectionId,
                            e.target.value === "" || !Number.isFinite(v) ? null : v
                          );
                        }}
                        className="w-16 rounded border border-[#2A3447] bg-[#121824] px-1.5 py-0.5 text-right font-num text-[11px] font-semibold text-[#F3F5F7]"
                      />
                    </label>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Inline Add Selection Drawer */}
        <div>
          <button
            type="button"
            id="toggle-add-selection-btn"
            onClick={() => setShowAddPicker((v) => !v)}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#242D3C] bg-[#131922] py-2 text-xs font-medium text-[#D1D7E0] hover:bg-[#1A2230]"
          >
            <Plus className="h-3.5 w-3.5 text-emerald-400" />
            {showAddPicker ? "Cerrar selector de cuotas" : "Añadir selección disponible"}
          </button>

          {showAddPicker && (
            <div className="mt-2.5 max-h-56 space-y-1.5 overflow-y-auto rounded-xl border border-[#1E2531] bg-[#0B0F15] p-2">
              {allEligibleSelections.slice(0, 24).map((sel: EvaluatedSelection) => {
                const selected = slipSelections.some(
                  (s) => s.selectionId === sel.selectionId
                );
                return (
                  <button
                    key={sel.selectionId}
                    type="button"
                    onClick={() => toggleSlipSelection(sel)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      selected
                        ? "bg-emerald-500/15 ring-1 ring-emerald-500/40"
                        : "bg-[#11161E] hover:bg-[#171E29]"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate text-xs font-medium text-[#F3F5F7]">
                          {sel.label}
                        </p>
                        {renderSelectionBadges(sel)}
                      </div>
                      <p className="truncate text-[10px] text-[#7E899B]">
                        {sel.matchLabel} · Prob {formatPercent(sel.estimatedProb, true)}
                      </p>
                    </div>
                    <span className="shrink-0 font-num text-xs font-bold text-amber-300">
                      {sel.isSpecialEstimate
                        ? `≥${formatOdds(sel.minProfitableOdds)}`
                        : formatOdds(sel.odds)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Custom Stake Controls & Instant Recalculation */}
        {slipSelections.length > 0 && (
          <div className="space-y-3 border-t border-[#1D2430] pt-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 font-num text-xs text-[#7E899B]">
                  {settings.currency === "PEN" ? "S/" : "$"}
                </span>
                <input
                  id="parlay-stake-input"
                  type="number"
                  inputMode="decimal"
                  min="1"
                  step="0.5"
                  value={customStakeInput}
                  placeholder={String(Math.max(1, budget.baseUnit))}
                  onChange={(e) => setCustomStakeInput(e.target.value)}
                  className="w-full rounded-xl border border-[#242C38] bg-[#0B0E13] py-2 pr-3 pl-8 font-num text-xs font-semibold text-[#F3F5F7] outline-none focus:border-emerald-500/60"
                />
              </div>

              {[0.5, 1, 2].map((mult) => (
                <button
                  key={mult}
                  type="button"
                  onClick={() =>
                    setCustomStakeInput(
                      String(Math.max(1, Math.round(budget.baseUnit * mult * 100) / 100))
                    )
                  }
                  className="rounded-lg border border-[#222A37] bg-[#131922] px-2.5 py-2 font-num text-[11px] font-medium text-[#C5CCD8] hover:border-[#323E52]"
                >
                  {mult}u
                </button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#0D1117] p-2.5 text-center ring-1 ring-[#1D2430]">
              <div>
                <span className="block text-[10px] text-[#7E899B]">Cuota total</span>
                <span className="mt-0.5 block font-num text-sm font-bold text-amber-300">
                  {formatOdds(parlayCalc.combinedOdds)}
                </span>
              </div>
              <div className="border-x border-[#1C232E]">
                <span className="block text-[10px] text-[#7E899B]">Ganancia neta</span>
                <span className="mt-0.5 block font-num text-sm font-bold text-emerald-400">
                  +{formatMoney(parlayCalc.netProfit, settings.currency)}
                </span>
              </div>
              <div>
                <span className="block text-[10px] text-[#7E899B]">EV estimado</span>
                <span
                  className={`mt-0.5 block font-num text-sm font-semibold ${
                    parlayCalc.expectedValuePct >= 0 ? "text-emerald-300" : "text-red-300"
                  }`}
                >
                  {parlayCalc.expectedValuePct >= 0 ? "+" : ""}
                  {parlayCalc.expectedValuePct.toFixed(1)}%
                </span>
              </div>
            </div>

            <button
              type="button"
              id="register-custom-parlay-btn"
              onClick={handleRegisterCustomParlay}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-amber-400 py-2.5 text-xs font-semibold text-[#090B0E] transition-colors hover:bg-amber-300"
            >
              <CheckCircle2 className="h-4 w-4" />
              Registrar combinada ({formatMoney(parlayCalc.stake, settings.currency)})
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
