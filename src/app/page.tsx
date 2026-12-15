"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  FlaskConical,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { useBetStore } from "@/hooks/useBetStore";
import { getAllValueBets, getTopOpportunities } from "@/lib/engine/probabilityEngine";
import { RISK_CONFIGS } from "@/lib/engine/ticketBuilder";
import {
  formatLocalDateHeader,
  formatLocalTime,
  formatMoney,
  formatOdds,
  formatPercent,
} from "@/lib/formatters";
import type { Currency, RiskProfile } from "@/types/betting";

const RISK_OPTIONS: RiskProfile[] = ["conservador", "moderado", "agresivo"];
const QUICK_AMOUNTS = [200, 500, 1000, 2500];

export default function DashboardPage() {
  const {
    hydrated,
    nowMs,
    settings,
    activeBalance,
    budget,
    dailyStatus,
    marketData,
    updateBankroll,
    updateRiskProfile,
    updateStopLimits,
    toggleSimulationMode,
    resetPaperAccount,
  } = useBetStore();

  const [balanceDraft, setBalanceDraft] = useState<string | null>(null);
  const [showStopEditor, setShowStopEditor] = useState(false);
  const [stopLossDraft, setStopLossDraft] = useState<string>(String(settings.stopLossPct));
  const [stopWinDraft, setStopWinDraft] = useState<string>(String(settings.stopWinPct));

  const balanceInput = balanceDraft ?? String(activeBalance);
  const effectiveNowMs = nowMs > 0 ? nowMs : undefined;

  const playableOddsCount = useMemo(
    () => marketData.matches.filter((m) => m.isPreMatch && m.hasOdds).length,
    [marketData.matches]
  );

  const valueBetsCount = useMemo(
    () =>
      getAllValueBets(marketData.matches, settings.includeReferenceOdds, effectiveNowMs)
        .length,
    [marketData.matches, settings.includeReferenceOdds, effectiveNowMs]
  );

  const topOpportunities = useMemo(
    () =>
      getTopOpportunities(
        marketData.matches,
        settings.includeReferenceOdds,
        3,
        effectiveNowMs
      ),
    [marketData.matches, settings.includeReferenceOdds, effectiveNowMs]
  );

  const handleBalanceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const numeric = Number(balanceInput.replace(",", "."));
    if (!Number.isFinite(numeric) || numeric < 0) return;
    updateBankroll(numeric);
    setBalanceDraft(null);
  };

  const handleCurrencyChange = (currency: Currency) => {
    updateBankroll(activeBalance, currency);
  };

  const handleToggleStopEditor = () => {
    if (!showStopEditor) {
      setStopLossDraft(String(settings.stopLossPct));
      setStopWinDraft(String(settings.stopWinPct));
    }
    setShowStopEditor((v) => !v);
  };

  const handleSaveStopLimits = (e: React.FormEvent) => {
    e.preventDefault();
    const sl = Number(stopLossDraft);
    const sw = Number(stopWinDraft);
    if (!Number.isFinite(sl) || !Number.isFinite(sw)) return;
    updateStopLimits(sl, sw);
    setShowStopEditor(false);
  };

  const dailyLossPct =
    dailyStatus.stopLossLimit > 0 && dailyStatus.realizedPnlToday < 0
      ? Math.min(100, (Math.abs(dailyStatus.realizedPnlToday) / dailyStatus.stopLossLimit) * 100)
      : 0;

  const dailyWinPct =
    dailyStatus.stopWinTarget > 0 && dailyStatus.realizedPnlToday > 0
      ? Math.min(100, (dailyStatus.realizedPnlToday / dailyStatus.stopWinTarget) * 100)
      : 0;

  return (
    <div className="space-y-4">
      {/* Page Title & Mode Switch */}
      <section className="flex items-end justify-between">
        <div>
          <p className="text-xs font-medium tracking-wide text-[#838D9E] uppercase">
            {formatLocalDateHeader(marketData.dateKey)} · Lima (UTC-5)
          </p>
          <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-[#F3F5F7]">
            Control de Bankroll
          </h1>
        </div>
        <div className="inline-flex rounded-lg bg-[#11151B] p-0.5 ring-1 ring-[#1F2631]">
          <button
            type="button"
            id="mode-paper-btn"
            onClick={() => toggleSimulationMode(true)}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
              settings.isSimulationMode
                ? "bg-amber-500/20 text-amber-300"
                : "text-[#838D9E] hover:text-[#D1D7E0]"
            }`}
          >
            Simulación
          </button>
          <button
            type="button"
            id="mode-real-btn"
            onClick={() => toggleSimulationMode(false)}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
              !settings.isSimulationMode
                ? "bg-emerald-500/20 text-emerald-300"
                : "text-[#838D9E] hover:text-[#D1D7E0]"
            }`}
          >
            Real
          </button>
        </div>
      </section>

      {/* Mock Mode Informative Notice */}
      {marketData.source === "mock" && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[#242C38] bg-[#11151B] px-3.5 py-2.5 text-xs text-[#9BA4B2]">
          <FlaskConical className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <p className="leading-relaxed">
            <span className="font-medium text-[#E5E9F0]">Modo Datos de Prueba activo.</span>{" "}
            Cartelera realista de fútbol y NBA con cuotas de Betano lista para evaluar la app.
          </p>
        </div>
      )}

      {/* Bankroll Card */}
      <section className="surface-card rounded-2xl p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-medium text-[#9BA4B2]">
            <Wallet className="h-4 w-4 text-emerald-400" />
            <span>
              {settings.isSimulationMode ? "Saldo ficticio (Paper)" : "Saldo real disponible"}
            </span>
          </div>

          <div className="inline-flex rounded-lg bg-[#0B0E13] p-0.5 ring-1 ring-[#1F2631]">
            {(["PEN", "USD"] as Currency[]).map((cur) => (
              <button
                key={cur}
                type="button"
                id={`currency-${cur.toLowerCase()}-btn`}
                onClick={() => handleCurrencyChange(cur)}
                className={`rounded-md px-2 py-0.5 font-num text-[11px] font-semibold transition-colors ${
                  settings.currency === cur
                    ? "bg-[#1D2430] text-[#F3F5F7]"
                    : "text-[#6D7788] hover:text-[#B5BECB]"
                }`}
              >
                {cur === "PEN" ? "PEN S/" : "USD $"}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-2.5 flex items-baseline justify-between">
          <p className="font-num text-3xl font-bold tracking-tight text-[#F3F5F7]">
            {hydrated ? formatMoney(activeBalance, settings.currency) : "—"}
          </p>
          {settings.isSimulationMode && (
            <button
              type="button"
              id="reset-paper-btn"
              onClick={() => resetPaperAccount(1000)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[#8E98A8] transition-colors hover:bg-[#171C24] hover:text-[#F3F5F7]"
            >
              <RotateCcw className="h-3 w-3" />
              Reiniciar
            </button>
          )}
        </div>

        {/* Balance Update Form */}
        <form onSubmit={handleBalanceSubmit} className="mt-3.5 flex gap-2">
          <div className="relative flex-1">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 font-num text-xs font-semibold text-[#7A8496]">
              {settings.currency === "PEN" ? "S/" : "$"}
            </span>
            <input
              id="bankroll-input"
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={balanceInput}
              onChange={(e) => setBalanceDraft(e.target.value)}
              placeholder="Ej. 500"
              className="w-full rounded-xl border border-[#242C38] bg-[#0B0E13] py-2.5 pr-3 pl-8 font-num text-sm font-medium text-[#F3F5F7] outline-none transition-colors focus:border-emerald-500/60"
            />
          </div>
          <button
            type="submit"
            id="save-bankroll-btn"
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-[#06130D] transition-colors hover:bg-emerald-400 active:scale-[0.99]"
          >
            <Check className="h-4 w-4" strokeWidth={2.5} />
            Actualizar
          </button>
        </form>

        {/* Quick Amount Chips */}
        <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {QUICK_AMOUNTS.map((amt) => (
            <button
              key={amt}
              type="button"
              onClick={() => {
                setBalanceDraft(null);
                updateBankroll(amt);
              }}
              className="shrink-0 rounded-lg border border-[#1F2631] bg-[#0E1218] px-2.5 py-1 font-num text-[11px] font-medium text-[#9BA4B2] transition-colors hover:border-[#2E3847] hover:text-[#F3F5F7]"
            >
              {settings.currency === "PEN" ? `S/ ${amt}` : `$ ${amt}`}
            </button>
          ))}
        </div>

        {/* Auto-calculated Stake Unit & Daily Cap */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 border-t border-[#1C222D] pt-3.5">
          <div className="rounded-xl bg-[#0D1117] px-3 py-2.5 ring-1 ring-[#1B222C]">
            <span className="block text-[11px] text-[#838D9E]">
              Stake base ({formatPercent(budget.riskConfig.baseUnitPct, true)})
            </span>
            <span className="mt-0.5 block font-num text-base font-semibold text-emerald-400">
              {hydrated ? formatMoney(budget.baseUnit, settings.currency) : "—"}
            </span>
          </div>
          <div className="rounded-xl bg-[#0D1117] px-3 py-2.5 ring-1 ring-[#1B222C]">
            <span className="block text-[11px] text-[#838D9E]">
              Tope diario ({formatPercent(budget.riskConfig.dailyCapPct, true)})
            </span>
            <span className="mt-0.5 block font-num text-base font-semibold text-[#F3F5F7]">
              {hydrated ? formatMoney(budget.dailyCap, settings.currency) : "—"}
            </span>
            <span className="block font-num text-[10px] text-[#6F7A8C]">
              Disponible: {hydrated ? formatMoney(budget.remainingDailyCap, settings.currency) : "—"}
            </span>
          </div>
        </div>
      </section>

      {/* Risk Profile Selector */}
      <section className="surface-card rounded-2xl p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#F3F5F7]">Perfil de Riesgo</h2>
          <span className="font-num text-[11px] text-[#838D9E]">
            Kelly ×{budget.riskConfig.kellyMultiplier.toFixed(2)}
          </span>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-2">
          {RISK_OPTIONS.map((profileKey) => {
            const cfg = RISK_CONFIGS[profileKey];
            const selected = settings.riskProfile === profileKey;
            return (
              <button
                key={profileKey}
                type="button"
                id={`risk-${profileKey}-btn`}
                onClick={() => updateRiskProfile(profileKey)}
                className={`rounded-xl border px-2.5 py-2.5 text-left transition-all ${
                  selected
                    ? "border-emerald-500/60 bg-emerald-500/12 text-[#F3F5F7]"
                    : "border-[#1F2631] bg-[#0D1117] text-[#9BA4B2] hover:border-[#2D3646]"
                }`}
              >
                <span className="block text-xs font-semibold">{cfg.label}</span>
                <span className="mt-0.5 block font-num text-[10px] text-[#838D9E]">
                  Tope {Math.round(cfg.dailyCapPct * 100)}%
                </span>
              </button>
            );
          })}
        </div>

        <p className="mt-2.5 text-xs leading-relaxed text-[#8E98A8]">
          {budget.riskConfig.description}
        </p>
      </section>

      {/* Stop-Loss & Stop-Win Monitor */}
      <section className="surface-card rounded-2xl p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-[#F3F5F7]">Stop-Loss y Stop-Win</h2>
          </div>
          <button
            type="button"
            id="toggle-stop-editor-btn"
            onClick={handleToggleStopEditor}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[#8E98A8] hover:bg-[#171C24] hover:text-[#F3F5F7]"
          >
            <SlidersHorizontal className="h-3 w-3" />
            Ajustar
          </button>
        </div>

        <div className="mt-3 flex items-baseline justify-between">
          <span className="text-xs text-[#8E98A8]">Resultado neto de hoy</span>
          <span
            className={`font-num text-lg font-bold ${
              dailyStatus.realizedPnlToday > 0
                ? "text-emerald-400"
                : dailyStatus.realizedPnlToday < 0
                  ? "text-red-400"
                  : "text-[#F3F5F7]"
            }`}
          >
            {hydrated
              ? formatMoney(dailyStatus.realizedPnlToday, settings.currency, true)
              : "—"}
          </span>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <div className="flex items-center justify-between gap-1 text-[10.5px]">
              <span className="truncate text-[#8E98A8]">Loss (-{settings.stopLossPct}%)</span>
              <span className="shrink-0 whitespace-nowrap font-num font-medium text-red-400">
                -{formatMoney(dailyStatus.stopLossLimit, settings.currency)}
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#19202B]">
              <div
                className="h-full rounded-full bg-red-500 transition-all"
                style={{ width: `${dailyLossPct}%` }}
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-1 text-[10.5px]">
              <span className="truncate text-[#8E98A8]">Win (+{settings.stopWinPct}%)</span>
              <span className="shrink-0 whitespace-nowrap font-num font-medium text-emerald-400">
                +{formatMoney(dailyStatus.stopWinTarget, settings.currency)}
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#19202B]">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all"
                style={{ width: `${dailyWinPct}%` }}
              />
            </div>
          </div>
        </div>

        {dailyStatus.stopLossHit && (
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-red-500/12 px-3 py-2 text-xs text-red-200 ring-1 ring-red-500/25">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
            <span>Límite diario de pérdida alcanzado. Protege tu bankroll hoy.</span>
          </div>
        )}

        {showStopEditor && (
          <form
            onSubmit={handleSaveStopLimits}
            className="mt-3.5 grid grid-cols-2 gap-2.5 border-t border-[#1C222D] pt-3"
          >
            <label className="text-[11px] text-[#9BA4B2]">
              Stop-Loss (%)
              <input
                type="number"
                min="2"
                max="50"
                value={stopLossDraft}
                onChange={(e) => setStopLossDraft(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#242C38] bg-[#0B0E13] px-2.5 py-1.5 font-num text-xs text-[#F3F5F7]"
              />
            </label>
            <label className="text-[11px] text-[#9BA4B2]">
              Stop-Win (%)
              <input
                type="number"
                min="5"
                max="100"
                value={stopWinDraft}
                onChange={(e) => setStopWinDraft(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#242C38] bg-[#0B0E13] px-2.5 py-1.5 font-num text-xs text-[#F3F5F7]"
              />
            </label>
            <button
              type="submit"
              className="col-span-2 rounded-lg bg-[#1D2430] py-2 text-xs font-semibold text-[#F3F5F7] hover:bg-[#273142]"
            >
              Guardar límites
            </button>
          </form>
        )}
      </section>

      {/* Daily Scan Summary KPIs */}
      <section className="grid grid-cols-3 gap-2.5">
        <Link
          href="/matches"
          className="surface-card rounded-2xl p-3 transition-colors hover:border-[#2C3647]"
        >
          <span className="block text-[11px] text-[#838D9E]">Próximos PET</span>
          <span className="mt-1 block font-num text-xl font-bold text-[#F3F5F7]">
            {marketData.loading ? "…" : marketData.diagnostics.upcomingPreMatchCount}
          </span>
          <span className="mt-0.5 block text-[10px] text-[#6E798B]">
            {marketData.diagnostics.windowExtended24h ? "Próx. 24h" : "Hoy Perú"}
          </span>
        </Link>

        <Link
          href="/matches"
          className="surface-card rounded-2xl p-3 transition-colors hover:border-[#2C3647]"
        >
          <span className="block text-[11px] text-[#838D9E]">Con cuotas</span>
          <span className="mt-1 block font-num text-xl font-bold text-amber-400">
            {marketData.loading ? "…" : playableOddsCount}
          </span>
          <span className="mt-0.5 block font-num text-[10px] text-[#6E798B]">
            {marketData.diagnostics.betanoCount} Bet · {marketData.diagnostics.referenceCount} Ref
          </span>
        </Link>

        <Link
          href="/tickets"
          className="surface-card rounded-2xl p-3 transition-colors hover:border-[#2C3647]"
        >
          <span className="block text-[11px] text-[#838D9E]">Value EV+</span>
          <span className="mt-1 block font-num text-xl font-bold text-emerald-400">
            {marketData.loading ? "…" : valueBetsCount}
          </span>
          <span className="mt-0.5 block text-[10px] text-[#6E798B]">Detectadas</span>
        </Link>
      </section>

      {/* Top Opportunities Preview (EV+ or Alta Probabilidad fallback) */}
      <section className="surface-card rounded-2xl p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-[#F3F5F7]">
              {topOpportunities.isFallbackHighProb
                ? "Top Alta Probabilidad"
                : "Top Value Bets (EV+)"}
            </h2>
          </div>
          <Link
            href="/tickets"
            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:text-emerald-300"
          >
            Ver tickets
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="mt-3 space-y-2.5">
          {marketData.loading ? (
            <div className="space-y-2">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-16 animate-pulse rounded-xl bg-[#161C25]"
                />
              ))}
            </div>
          ) : topOpportunities.selections.length === 0 ? (
            <p className="text-xs text-[#838D9E]">
              Sin cuotas disponibles en este corte. Revisa el diagnóstico en la pestaña Partidos.
            </p>
          ) : (
            topOpportunities.selections.map((sel) => (
              <div
                key={sel.selectionId}
                className="flex items-center justify-between gap-3 rounded-xl bg-[#0D1117] px-3 py-2.5 ring-1 ring-[#1C232E]"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[10px] text-[#7E899B]">
                    <span className="truncate">{sel.league}</span>
                    <span>·</span>
                    <span className="shrink-0 font-num">
                      {sel.dayLabel} {formatLocalTime(sel.commenceTime, settings.timezone)}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <p className="truncate text-xs font-semibold text-[#F3F5F7]">
                      {sel.label}
                    </p>
                    <span
                      className={`shrink-0 rounded px-1 py-0.2 text-[9px] font-semibold ${
                        sel.oddsSource === "betano"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-sky-500/15 text-sky-300"
                      }`}
                    >
                      {sel.oddsSource === "betano" ? "Betano" : "Ref."}
                    </span>
                  </div>
                  <p className="truncate text-[11px] text-[#8E98A8]">{sel.matchLabel}</p>
                </div>

                <div className="shrink-0 text-right">
                  {sel.isValueBet ? (
                    <span className="inline-block rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-num text-[10px] font-semibold text-emerald-300">
                      EV {formatPercent(sel.expectedValue, true, true)}
                    </span>
                  ) : (
                    <span className="inline-block rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                      Alta Prob.
                    </span>
                  )}
                  <div className="mt-1 flex items-center justify-end gap-1.5 font-num text-xs">
                    <span className="text-[#8E98A8]">
                      {formatPercent(sel.estimatedProb, true)}
                    </span>
                    <span className="rounded bg-[#171E29] px-1.5 py-0.5 font-bold text-amber-300">
                      {formatOdds(sel.odds)}
                    </span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <Link
          href="/tickets"
          id="dashboard-go-tickets-btn"
          className="mt-3.5 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 py-2.5 text-xs font-semibold text-[#06130D] transition-colors hover:bg-emerald-400"
        >
          <TrendingUp className="h-4 w-4" />
          Ver los 3 Tickets sugeridos para mi saldo
        </Link>
      </section>
    </div>
  );
}
