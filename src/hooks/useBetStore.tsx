"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { analyzeMatchesWithOdds } from "@/lib/engine/probabilityEngine";
import {
  computeBankrollMetrics,
  RISK_CONFIGS,
  roundMoney,
  type BankrollBudgetMetrics,
} from "@/lib/engine/ticketBuilder";
import { DEFAULT_TIMEZONE, getDateKeyInTimezone } from "@/lib/formatters";
import type {
  ApiDiagnostics,
  BankrollSettings,
  BetStatus,
  Currency,
  EvaluatedSelection,
  GeneratedTicket,
  MatchesApiResponse,
  MatchWithAnalysis,
  OddsApiResponse,
  RecordedBet,
  RiskProfile,
} from "@/types/betting";

const STORAGE_KEY = "bet-personal:state:v1";

interface PersistedState {
  settings: BankrollSettings;
  history: RecordedBet[];
}

const DEFAULT_SETTINGS: BankrollSettings = {
  currency: "PEN",
  realBalance: 500,
  paperBalance: 1000,
  initialRealBalance: 500,
  initialPaperBalance: 1000,
  riskProfile: "moderado",
  isSimulationMode: true,
  includeReferenceOdds: true,
  stopLossPct: RISK_CONFIGS.moderado.defaultStopLossPct,
  stopWinPct: RISK_CONFIGS.moderado.defaultStopWinPct,
  timezone: DEFAULT_TIMEZONE,
  hasOnboarded: false,
};

const DEFAULT_PERSISTED: PersistedState = {
  settings: DEFAULT_SETTINGS,
  history: [],
};

interface DailyStatusSummary {
  dateKey: string;
  stakedToday: number;
  realizedPnlToday: number;
  pendingExposureToday: number;
  stopLossHit: boolean;
  stopWinHit: boolean;
  stopLossLimit: number;
  stopWinTarget: number;
}

export interface MarketDiagnosticsSummary {
  betanoCount: number;
  referenceCount: number;
  withoutOddsCount: number;
  todayCount: number;
  tomorrowCount: number;
  windowExtended24h: boolean;
  matchesApi?: ApiDiagnostics;
  oddsApi?: ApiDiagnostics;
}

interface RawMarketPayload {
  matchesJson: MatchesApiResponse | null;
  oddsJson: OddsApiResponse | null;
  loading: boolean;
  error: string | null;
}

interface MarketDataState {
  matches: MatchWithAnalysis[];
  loading: boolean;
  error: string | null;
  source: "live" | "mock";
  dateKey: string;
  updatedAt: string | null;
  notice: string | null;
  diagnostics: MarketDiagnosticsSummary;
}

interface BetStoreContextValue {
  hydrated: boolean;
  settings: BankrollSettings;
  activeBalance: number;
  activeInitialBalance: number;
  budget: BankrollBudgetMetrics;
  history: RecordedBet[];
  dailyStatus: DailyStatusSummary;
  marketData: MarketDataState;
  slipSelections: EvaluatedSelection[];
  customOddsOverrides: Record<string, number>;
  toastMessage: string | null;
  clearToast: () => void;
  showToast: (msg: string) => void;
  updateBankroll: (amount: number, currency?: Currency) => void;
  updateRiskProfile: (profile: RiskProfile) => void;
  updateStopLimits: (stopLossPct: number, stopWinPct: number) => void;
  toggleSimulationMode: (enabled?: boolean) => void;
  toggleIncludeReferenceOdds: (enabled?: boolean) => void;
  setCustomOdds: (selectionId: string, odds: number | null) => void;
  resetPaperAccount: (newBalance?: number) => void;
  completeOnboarding: (balance: number, currency: Currency, profile: RiskProfile) => void;
  recordTicketBet: (ticket: GeneratedTicket) => void;
  recordCustomBet: (
    title: string,
    selections: EvaluatedSelection[],
    stake: number,
    ticketCode?: "A" | "B" | "C" | "CUSTOM"
  ) => void;
  settleBet: (betId: string, newStatus: Exclude<BetStatus, "pending">) => void;
  deleteBet: (betId: string) => void;
  toggleSlipSelection: (selection: EvaluatedSelection) => void;
  loadSelectionsIntoSlip: (selections: EvaluatedSelection[]) => void;
  clearSlip: () => void;
  refreshMarketData: () => Promise<void>;
}

const BetStoreContext = createContext<BetStoreContextValue | null>(null);

function loadPersistedState(): PersistedState {
  if (typeof window === "undefined") return DEFAULT_PERSISTED;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PERSISTED;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    return {
      settings: {
        ...DEFAULT_SETTINGS,
        ...(parsed.settings ?? {}),
        timezone: parsed.settings?.timezone || DEFAULT_TIMEZONE,
        includeReferenceOdds:
          typeof parsed.settings?.includeReferenceOdds === "boolean"
            ? parsed.settings.includeReferenceOdds
            : true,
      },
      history: Array.isArray(parsed.history) ? parsed.history : [],
    };
  } catch {
    return DEFAULT_PERSISTED;
  }
}

const EMPTY_DIAGNOSTICS: MarketDiagnosticsSummary = {
  betanoCount: 0,
  referenceCount: 0,
  withoutOddsCount: 0,
  todayCount: 0,
  tomorrowCount: 0,
  windowExtended24h: false,
};

export function BetStoreProvider({ children }: { children: React.ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const [state, setState] = useState<PersistedState>(DEFAULT_PERSISTED);
  const [slipSelectionIds, setSlipSelectionIds] = useState<string[]>([]);
  const [customOddsOverrides, setCustomOddsOverrides] = useState<Record<string, number>>({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [clientTodayKey, setClientTodayKey] = useState<string>("");

  const [rawMarket, setRawMarket] = useState<RawMarketPayload>({
    matchesJson: null,
    oddsJson: null,
    loading: true,
    error: null,
  });

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const clearToast = useCallback(() => {
    setToastMessage(null);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  useEffect(() => {
    const stored = loadPersistedState();
    const tz = stored.settings.timezone || DEFAULT_TIMEZONE;
    const today = getDateKeyInTimezone(new Date(), tz);
    setState(stored);
    setClientTodayKey(today);
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota issues
    }
  }, [state, hydrated]);

  const refreshMarketData = useCallback(async () => {
    const tz = state.settings.timezone || DEFAULT_TIMEZONE;
    setRawMarket((prev) => ({ ...prev, loading: true, error: null }));

    try {
      const [matchesRes, oddsRes] = await Promise.all([
        fetch(`/api/matches?tz=${encodeURIComponent(tz)}`),
        fetch(`/api/odds?tz=${encodeURIComponent(tz)}`),
      ]);

      if (!matchesRes.ok || !oddsRes.ok) {
        throw new Error("No se pudo sincronizar la cartelera deportiva.");
      }

      const matchesJson = (await matchesRes.json()) as MatchesApiResponse;
      const oddsJson = (await oddsRes.json()) as OddsApiResponse;

      setRawMarket({
        matchesJson,
        oddsJson,
        loading: false,
        error: null,
      });
    } catch (err) {
      setRawMarket((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : "Error inesperado al cargar partidos",
      }));
    }
  }, [state.settings.timezone]);

  useEffect(() => {
    void refreshMarketData();
  }, [refreshMarketData]);

  // Re-evaluate matches reactively whenever raw payloads OR user custom Betano odds change
  const marketData = useMemo<MarketDataState>(() => {
    const { matchesJson, oddsJson, loading, error } = rawMarket;
    if (!matchesJson || !oddsJson) {
      return {
        matches: [],
        loading,
        error,
        source: "mock",
        dateKey: "",
        updatedAt: null,
        notice: null,
        diagnostics: EMPTY_DIAGNOSTICS,
      };
    }

    const tz = state.settings.timezone || DEFAULT_TIMEZONE;
    const effectiveDateKey = matchesJson.date || oddsJson.date;
    const analyzed = analyzeMatchesWithOdds(
      matchesJson.matches,
      oddsJson.oddsByMatch,
      oddsJson.oddsEntries,
      effectiveDateKey,
      tz,
      customOddsOverrides
    );

    const isLive = matchesJson.source === "live" || oddsJson.source === "live";
    const betanoCount = analyzed.filter((m) => m.oddsSource === "betano").length;
    const referenceCount = analyzed.filter((m) => m.oddsSource === "reference").length;
    const withoutOddsCount = analyzed.filter((m) => !m.hasOdds).length;
    const todayCount = analyzed.filter((m) => m.dayLabel === "Hoy").length;
    const tomorrowCount = analyzed.filter((m) => m.dayLabel === "Mañana").length;

    return {
      matches: analyzed,
      loading,
      error,
      source: isLive ? "live" : "mock",
      dateKey: effectiveDateKey,
      updatedAt: oddsJson.updatedAt || matchesJson.updatedAt,
      notice: matchesJson.notice || oddsJson.notice || null,
      diagnostics: {
        betanoCount,
        referenceCount,
        withoutOddsCount,
        todayCount,
        tomorrowCount,
        windowExtended24h: Boolean(
          matchesJson.diagnostics?.windowExtended24h ||
            oddsJson.diagnostics?.windowExtended24h ||
            tomorrowCount > 0
        ),
        matchesApi: matchesJson.diagnostics,
        oddsApi: oddsJson.diagnostics,
      },
    };
  }, [rawMarket, state.settings.timezone, customOddsOverrides]);

  // Resolve slip selections dynamically from evaluated matches so custom Betano odds stay in sync
  const slipSelections = useMemo<EvaluatedSelection[]>(() => {
    if (slipSelectionIds.length === 0) return [];
    const lookup = new Map<string, EvaluatedSelection>();
    for (const m of marketData.matches) {
      for (const s of m.selections) {
        lookup.set(s.selectionId, s);
      }
    }
    return slipSelectionIds
      .map((id) => lookup.get(id))
      .filter((s): s is EvaluatedSelection => Boolean(s));
  }, [slipSelectionIds, marketData.matches]);

  const setCustomOdds = useCallback(
    (selectionId: string, odds: number | null) => {
      setCustomOddsOverrides((prev) => {
        const next = { ...prev };
        if (odds === null || !Number.isFinite(odds) || odds <= 1.02) {
          delete next[selectionId];
        } else {
          next[selectionId] = Number(odds.toFixed(2));
        }
        return next;
      });
    },
    []
  );

  const activeBalance = state.settings.isSimulationMode
    ? state.settings.paperBalance
    : state.settings.realBalance;

  const activeInitialBalance = state.settings.isSimulationMode
    ? state.settings.initialPaperBalance
    : state.settings.initialRealBalance;

  const todayKey = marketData.dateKey || clientTodayKey;

  const dailyStatus = useMemo<DailyStatusSummary>(() => {
    const modeBetsToday = state.history.filter(
      (b) => b.dateKey === todayKey && b.isSimulation === state.settings.isSimulationMode
    );

    const stakedToday = roundMoney(
      modeBetsToday
        .filter((b) => b.status !== "void")
        .reduce((sum, b) => sum + b.stake, 0)
    );

    const pendingExposureToday = roundMoney(
      modeBetsToday
        .filter((b) => b.status === "pending")
        .reduce((sum, b) => sum + b.stake, 0)
    );

    const realizedPnlToday =
      Math.round(
        modeBetsToday
          .filter((b) => b.status === "won" || b.status === "lost")
          .reduce((sum, b) => sum + b.pnl, 0) * 100
      ) / 100;

    const startOfDayRef = Math.max(1, activeBalance - realizedPnlToday + pendingExposureToday);
    const stopLossLimit = roundMoney(startOfDayRef * (state.settings.stopLossPct / 100));
    const stopWinTarget = roundMoney(startOfDayRef * (state.settings.stopWinPct / 100));

    return {
      dateKey: todayKey,
      stakedToday,
      realizedPnlToday,
      pendingExposureToday,
      stopLossHit: realizedPnlToday <= -stopLossLimit && stopLossLimit > 0,
      stopWinHit: realizedPnlToday >= stopWinTarget && stopWinTarget > 0,
      stopLossLimit,
      stopWinTarget,
    };
  }, [
    state.history,
    todayKey,
    state.settings.isSimulationMode,
    state.settings.stopLossPct,
    state.settings.stopWinPct,
    activeBalance,
  ]);

  const budget = useMemo(
    () =>
      computeBankrollMetrics(
        activeBalance,
        state.settings.riskProfile,
        dailyStatus.stakedToday,
        state.settings.stopLossPct,
        state.settings.stopWinPct
      ),
    [
      activeBalance,
      state.settings.riskProfile,
      dailyStatus.stakedToday,
      state.settings.stopLossPct,
      state.settings.stopWinPct,
    ]
  );

  const updateBankroll = useCallback(
    (amount: number, currency?: Currency) => {
      const cleanAmount = Math.max(0, roundMoney(amount));
      setState((prev) => {
        const isSim = prev.settings.isSimulationMode;
        return {
          ...prev,
          settings: {
            ...prev.settings,
            currency: currency ?? prev.settings.currency,
            paperBalance: isSim ? cleanAmount : prev.settings.paperBalance,
            realBalance: !isSim ? cleanAmount : prev.settings.realBalance,
            initialPaperBalance:
              isSim && prev.history.filter((h) => h.isSimulation).length === 0
                ? cleanAmount
                : prev.settings.initialPaperBalance,
            initialRealBalance:
              !isSim && prev.history.filter((h) => !h.isSimulation).length === 0
                ? cleanAmount
                : prev.settings.initialRealBalance,
            hasOnboarded: true,
          },
        };
      });
      showToast("Saldo actualizado y unidades recalculadas");
    },
    [showToast]
  );

  const updateRiskProfile = useCallback(
    (profile: RiskProfile) => {
      const cfg = RISK_CONFIGS[profile];
      setState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          riskProfile: profile,
          stopLossPct: cfg.defaultStopLossPct,
          stopWinPct: cfg.defaultStopWinPct,
          hasOnboarded: true,
        },
      }));
      showToast(`Perfil ${cfg.label} activado`);
    },
    [showToast]
  );

  const updateStopLimits = useCallback(
    (stopLossPct: number, stopWinPct: number) => {
      setState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          stopLossPct: Math.min(50, Math.max(2, Math.round(stopLossPct))),
          stopWinPct: Math.min(100, Math.max(5, Math.round(stopWinPct))),
        },
      }));
      showToast("Límites de Stop-Loss y Stop-Win actualizados");
    },
    [showToast]
  );

  const toggleSimulationMode = useCallback((enabled?: boolean) => {
    setState((prev) => {
      const nextMode =
        typeof enabled === "boolean" ? enabled : !prev.settings.isSimulationMode;
      return {
        ...prev,
        settings: {
          ...prev.settings,
          isSimulationMode: nextMode,
        },
      };
    });
  }, []);

  const toggleIncludeReferenceOdds = useCallback((enabled?: boolean) => {
    setState((prev) => {
      const next =
        typeof enabled === "boolean" ? enabled : !prev.settings.includeReferenceOdds;
      return {
        ...prev,
        settings: {
          ...prev.settings,
          includeReferenceOdds: next,
        },
      };
    });
  }, []);

  const resetPaperAccount = useCallback(
    (newBalance = 1000) => {
      const clean = Math.max(10, roundMoney(newBalance));
      setState((prev) => ({
        settings: {
          ...prev.settings,
          paperBalance: clean,
          initialPaperBalance: clean,
        },
        history: prev.history.filter((b) => !b.isSimulation),
      }));
      showToast("Cuenta de simulación reiniciada");
    },
    [showToast]
  );

  const completeOnboarding = useCallback(
    (balance: number, currency: Currency, profile: RiskProfile) => {
      const clean = Math.max(10, roundMoney(balance));
      const cfg = RISK_CONFIGS[profile];
      setState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          currency,
          realBalance: prev.settings.isSimulationMode ? prev.settings.realBalance : clean,
          initialRealBalance: prev.settings.isSimulationMode
            ? prev.settings.initialRealBalance
            : clean,
          paperBalance: prev.settings.isSimulationMode ? clean : prev.settings.paperBalance,
          initialPaperBalance: prev.settings.isSimulationMode
            ? clean
            : prev.settings.initialPaperBalance,
          riskProfile: profile,
          stopLossPct: cfg.defaultStopLossPct,
          stopWinPct: cfg.defaultStopWinPct,
          hasOnboarded: true,
        },
      }));
      showToast("Bankroll configurado correctamente");
    },
    [showToast]
  );

  const recordCustomBet = useCallback(
    (
      title: string,
      selections: EvaluatedSelection[],
      stake: number,
      ticketCode: "A" | "B" | "C" | "CUSTOM" = "CUSTOM"
    ) => {
      if (selections.length === 0 || stake <= 0) return;

      const cleanStake = roundMoney(stake);
      const combinedOdds =
        Math.round(selections.reduce((acc, s) => acc * s.odds, 1) * 100) / 100;
      const potentialNetProfit = roundMoney(cleanStake * combinedOdds - cleanStake);

      setState((prev) => {
        const isSim = prev.settings.isSimulationMode;
        const currentBal = isSim ? prev.settings.paperBalance : prev.settings.realBalance;
        const nextBal = Math.max(0, roundMoney(currentBal - cleanStake));

        const newBet: RecordedBet = {
          id: `bet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          createdAt: new Date().toISOString(),
          dateKey: getDateKeyInTimezone(new Date(), prev.settings.timezone || DEFAULT_TIMEZONE),
          isSimulation: isSim,
          ticketCode,
          title,
          selections: selections.map((s) => ({
            selectionId: s.selectionId,
            matchId: s.matchId,
            matchLabel: s.matchLabel,
            sport: s.sport,
            league: s.league,
            marketType: s.marketType,
            label: s.label,
            odds: s.odds,
            estimatedProb: s.estimatedProb,
            isValueBet: s.isValueBet,
            oddsSource: s.oddsSource,
          })),
          combinedOdds,
          stake: cleanStake,
          potentialNetProfit,
          status: "pending",
          pnl: 0,
        };

        return {
          settings: {
            ...prev.settings,
            paperBalance: isSim ? nextBal : prev.settings.paperBalance,
            realBalance: !isSim ? nextBal : prev.settings.realBalance,
          },
          history: [newBet, ...prev.history],
        };
      });

      showToast(`Apuesta registrada: ${title}`);
    },
    [showToast]
  );

  const recordTicketBet = useCallback(
    (ticket: GeneratedTicket) => {
      if (ticket.type === "safe_singles" && ticket.singleAllocations?.length) {
        setState((prev) => {
          const isSim = prev.settings.isSimulationMode;
          const totalStake = roundMoney(
            ticket.singleAllocations!.reduce((s, a) => s + a.stake, 0)
          );
          const currentBal = isSim ? prev.settings.paperBalance : prev.settings.realBalance;
          const nextBal = Math.max(0, roundMoney(currentBal - totalStake));
          const nowIso = new Date().toISOString();
          const dKey = getDateKeyInTimezone(
            new Date(),
            prev.settings.timezone || DEFAULT_TIMEZONE
          );

          const createdBets: RecordedBet[] = ticket.singleAllocations!.map((alloc, i) => ({
            id: `bet-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            createdAt: nowIso,
            dateKey: dKey,
            isSimulation: isSim,
            ticketCode: "A",
            title: `Simple A${i + 1} · ${alloc.selection.label}`,
            selections: [
              {
                selectionId: alloc.selection.selectionId,
                matchId: alloc.selection.matchId,
                matchLabel: alloc.selection.matchLabel,
                sport: alloc.selection.sport,
                league: alloc.selection.league,
                marketType: alloc.selection.marketType,
                label: alloc.selection.label,
                odds: alloc.selection.odds,
                estimatedProb: alloc.selection.estimatedProb,
                isValueBet: alloc.selection.isValueBet,
                oddsSource: alloc.selection.oddsSource,
              },
            ],
            combinedOdds: alloc.selection.odds,
            stake: alloc.stake,
            potentialNetProfit: alloc.netProfit,
            status: "pending",
            pnl: 0,
          }));

          return {
            settings: {
              ...prev.settings,
              paperBalance: isSim ? nextBal : prev.settings.paperBalance,
              realBalance: !isSim ? nextBal : prev.settings.realBalance,
            },
            history: [...createdBets, ...prev.history],
          };
        });
        showToast(`${ticket.singleAllocations.length} apuestas simples del Ticket A registradas`);
        return;
      }

      recordCustomBet(ticket.title, ticket.selections, ticket.stake, ticket.code);
    },
    [recordCustomBet, showToast]
  );

  const settleBet = useCallback(
    (betId: string, newStatus: Exclude<BetStatus, "pending">) => {
      setState((prev) => {
        const target = prev.history.find((b) => b.id === betId);
        if (!target || target.status === newStatus) return prev;

        const returnForStatus = (status: BetStatus): number => {
          if (status === "won") return roundMoney(target.stake * target.combinedOdds);
          if (status === "void") return target.stake;
          return 0;
        };

        const pnlForStatus = (status: BetStatus): number => {
          if (status === "won") return target.potentialNetProfit;
          if (status === "lost") return -target.stake;
          return 0;
        };

        const prevReturn = returnForStatus(target.status);
        const nextReturn = returnForStatus(newStatus);
        const balanceDelta = roundMoney(nextReturn - prevReturn);

        const nextHistory = prev.history.map((b) =>
          b.id === betId
            ? {
                ...b,
                status: newStatus,
                settledAt: new Date().toISOString(),
                pnl: pnlForStatus(newStatus),
              }
            : b
        );

        const nextPaper = target.isSimulation
          ? Math.max(0, roundMoney(prev.settings.paperBalance + balanceDelta))
          : prev.settings.paperBalance;

        const nextReal = !target.isSimulation
          ? Math.max(0, roundMoney(prev.settings.realBalance + balanceDelta))
          : prev.settings.realBalance;

        return {
          settings: {
            ...prev.settings,
            paperBalance: nextPaper,
            realBalance: nextReal,
          },
          history: nextHistory,
        };
      });

      const labels: Record<Exclude<BetStatus, "pending">, string> = {
        won: "Marcada como Ganada",
        lost: "Marcada como Perdida",
        void: "Marcada como Nula (stake devuelto)",
      };
      showToast(labels[newStatus]);
    },
    [showToast]
  );

  const deleteBet = useCallback(
    (betId: string) => {
      setState((prev) => {
        const target = prev.history.find((b) => b.id === betId);
        if (!target) return prev;

        const refund = target.status === "pending" ? target.stake : 0;
        const nextPaper = target.isSimulation
          ? roundMoney(prev.settings.paperBalance + refund)
          : prev.settings.paperBalance;
        const nextReal = !target.isSimulation
          ? roundMoney(prev.settings.realBalance + refund)
          : prev.settings.realBalance;

        return {
          settings: {
            ...prev.settings,
            paperBalance: nextPaper,
            realBalance: nextReal,
          },
          history: prev.history.filter((b) => b.id !== betId),
        };
      });
      showToast("Registro eliminado del historial");
    },
    [showToast]
  );

  const toggleSlipSelection = useCallback(
    (selection: EvaluatedSelection) => {
      setSlipSelectionIds((prev) => {
        if (prev.includes(selection.selectionId)) {
          showToast("Selección quitada de la calculadora");
          return prev.filter((id) => id !== selection.selectionId);
        }
        // Replace existing pick from the same match
        const matchPrefix = `${selection.matchId}:`;
        const withoutSameMatch = prev.filter((id) => !id.startsWith(matchPrefix));
        showToast("Añadida a la Calculadora de Combinadas");
        return [...withoutSameMatch, selection.selectionId];
      });
    },
    [showToast]
  );

  const loadSelectionsIntoSlip = useCallback(
    (selections: EvaluatedSelection[]) => {
      setSlipSelectionIds(selections.map((s) => s.selectionId));
      showToast("Ticket cargado en la calculadora");
    },
    [showToast]
  );

  const clearSlip = useCallback(() => {
    setSlipSelectionIds([]);
  }, []);

  const value = useMemo<BetStoreContextValue>(
    () => ({
      hydrated,
      settings: state.settings,
      activeBalance,
      activeInitialBalance,
      budget,
      history: state.history,
      dailyStatus,
      marketData,
      slipSelections,
      customOddsOverrides,
      toastMessage,
      clearToast,
      showToast,
      updateBankroll,
      updateRiskProfile,
      updateStopLimits,
      toggleSimulationMode,
      toggleIncludeReferenceOdds,
      setCustomOdds,
      resetPaperAccount,
      completeOnboarding,
      recordTicketBet,
      recordCustomBet,
      settleBet,
      deleteBet,
      toggleSlipSelection,
      loadSelectionsIntoSlip,
      clearSlip,
      refreshMarketData,
    }),
    [
      hydrated,
      state.settings,
      state.history,
      activeBalance,
      activeInitialBalance,
      budget,
      dailyStatus,
      marketData,
      slipSelections,
      customOddsOverrides,
      toastMessage,
      clearToast,
      showToast,
      updateBankroll,
      updateRiskProfile,
      updateStopLimits,
      toggleSimulationMode,
      toggleIncludeReferenceOdds,
      setCustomOdds,
      resetPaperAccount,
      completeOnboarding,
      recordTicketBet,
      recordCustomBet,
      settleBet,
      deleteBet,
      toggleSlipSelection,
      loadSelectionsIntoSlip,
      clearSlip,
      refreshMarketData,
    ]
  );

  return <BetStoreContext.Provider value={value}>{children}</BetStoreContext.Provider>;
}

export function useBetStore(): BetStoreContextValue {
  const ctx = useContext(BetStoreContext);
  if (!ctx) {
    throw new Error("useBetStore debe usarse dentro de BetStoreProvider");
  }
  return ctx;
}
