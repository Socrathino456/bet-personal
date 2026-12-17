"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { analyzeMatchesWithOdds } from "@/lib/engine/probabilityEngine";
import {
  computeBankrollMetrics,
  RISK_CONFIGS,
  roundMoney,
  type BankrollBudgetMetrics,
} from "@/lib/engine/ticketBuilder";
import {
  DEFAULT_TIMEZONE,
  formatLocalTime,
  getDateKeyInTimezone,
} from "@/lib/formatters";
import {
  loadRefreshPreference,
  LOW_QUOTA_THRESHOLD,
  MANUAL_REFRESH_COOLDOWN_MS,
  reconcileDailyOddsSnapshot,
  saveRefreshPreference,
} from "@/lib/oddsSnapshot";
import type {
  ApiDiagnostics,
  AutoRefreshIntervalMinutes,
  BankrollSettings,
  BetStatus,
  Currency,
  EvaluatedSelection,
  GeneratedTicket,
  MatchAnalyzeApiResponse,
  MatchesApiResponse,
  MatchWithAnalysis,
  OddsApiResponse,
  OddsMovement,
  RecordedBet,
  RiskProfile,
} from "@/types/betting";

const STORAGE_KEY = "bet-personal:state:v1";

interface PersistedState {
  settings: BankrollSettings;
  history: RecordedBet[];
  customOddsOverrides: Record<string, number>;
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
  noRepeatMatches: true,
  stopLossPct: RISK_CONFIGS.moderado.defaultStopLossPct,
  stopWinPct: RISK_CONFIGS.moderado.defaultStopWinPct,
  timezone: DEFAULT_TIMEZONE,
  hasOnboarded: false,
};

const DEFAULT_PERSISTED: PersistedState = {
  settings: DEFAULT_SETTINGS,
  history: [],
  customOddsOverrides: {},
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
  upcomingPreMatchCount: number;
  liveOrFinishedCount: number;
  betanoCount: number;
  referenceCount: number;
  withoutOddsCount: number;
  todayCount: number;
  tomorrowCount: number;
  windowExtended24h: boolean;
  strongDropSelectionCount: number;
  strongDropMatchCount: number;
  lowQuotaAutoDisabled: boolean;
  matchesApi?: ApiDiagnostics;
  oddsApi?: ApiDiagnostics;
}

interface RawMarketPayload {
  matchesJson: MatchesApiResponse | null;
  oddsJson: OddsApiResponse | null;
  loading: boolean;
  error: string | null;
  fetchedAtIso: string | null;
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
  nowMs: number;
  settings: BankrollSettings;
  activeBalance: number;
  activeInitialBalance: number;
  budget: BankrollBudgetMetrics;
  history: RecordedBet[];
  dailyStatus: DailyStatusSummary;
  marketData: MarketDataState;
  slipSelections: EvaluatedSelection[];
  customOddsOverrides: Record<string, number>;
  analyzingMatchIds: Record<string, boolean>;
  autoRefreshMinutes: AutoRefreshIntervalMinutes;
  manualCooldownRemainingSec: number;
  isOnline: boolean;
  toastMessage: string | null;
  clearToast: () => void;
  showToast: (msg: string) => void;
  updateBankroll: (amount: number, currency?: Currency) => void;
  updateRiskProfile: (profile: RiskProfile) => void;
  updateStopLimits: (stopLossPct: number, stopWinPct: number) => void;
  toggleSimulationMode: (enabled?: boolean) => void;
  toggleIncludeReferenceOdds: (enabled?: boolean) => void;
  toggleNoRepeatMatches: (enabled?: boolean) => void;
  setAutoRefreshMinutes: (interval: AutoRefreshIntervalMinutes) => void;
  setCustomOdds: (selectionId: string, odds: number | null) => void;
  analyzeMatchOnDemand: (match: MatchWithAnalysis) => Promise<void>;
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
  refreshMarketData: (options?: { isManual?: boolean }) => Promise<void>;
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
        noRepeatMatches:
          typeof parsed.settings?.noRepeatMatches === "boolean"
            ? parsed.settings.noRepeatMatches
            : true,
      },
      history: Array.isArray(parsed.history) ? parsed.history : [],
      customOddsOverrides:
        parsed.customOddsOverrides && typeof parsed.customOddsOverrides === "object"
          ? parsed.customOddsOverrides
          : {},
    };
  } catch {
    return DEFAULT_PERSISTED;
  }
}

const EMPTY_DIAGNOSTICS: MarketDiagnosticsSummary = {
  upcomingPreMatchCount: 0,
  liveOrFinishedCount: 0,
  betanoCount: 0,
  referenceCount: 0,
  withoutOddsCount: 0,
  todayCount: 0,
  tomorrowCount: 0,
  windowExtended24h: false,
  strongDropSelectionCount: 0,
  strongDropMatchCount: 0,
  lowQuotaAutoDisabled: false,
};

function formatCooldownToast(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
}

export function BetStoreProvider({ children }: { children: React.ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const [nowMs, setNowMs] = useState<number>(0);
  const [state, setState] = useState<PersistedState>(DEFAULT_PERSISTED);
  const [slipSelectionIds, setSlipSelectionIds] = useState<string[]>([]);
  const [onDemandAnalyses, setOnDemandAnalyses] = useState<
    Record<string, MatchAnalyzeApiResponse>
  >({});
  const [analyzingMatchIds, setAnalyzingMatchIds] = useState<Record<string, boolean>>({});
  const [oddsMovements, setOddsMovements] = useState<Record<string, OddsMovement>>({});
  const [autoRefreshMinutes, setAutoRefreshMinutesState] =
    useState<AutoRefreshIntervalMinutes>(30);
  const [lowQuotaAutoDisabled, setLowQuotaAutoDisabled] = useState(false);
  const [manualCooldownUntil, setManualCooldownUntil] = useState<number>(0);
  const [manualCooldownRemainingSec, setManualCooldownRemainingSec] = useState<number>(0);
  const [isOnline, setIsOnline] = useState(true);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [clientTodayKey, setClientTodayKey] = useState<string>("");

  const lastFetchTimeMsRef = useRef<number>(0);
  const lastManualRefreshMsRef = useRef<number>(0);
  const isFetchingRef = useRef<boolean>(false);

  const [rawMarket, setRawMarket] = useState<RawMarketPayload>({
    matchesJson: null,
    oddsJson: null,
    loading: true,
    error: null,
    fetchedAtIso: null,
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

  // Hydrate persisted state & isolated auto-refresh preference safely after mount
  useEffect(() => {
    const stored = loadPersistedState();
    const tz = stored.settings.timezone || DEFAULT_TIMEZONE;
    const now = Date.now();
    const today = getDateKeyInTimezone(new Date(now), tz);
    setState(stored);
    setNowMs(now);
    setClientTodayKey(today);
    setAutoRefreshMinutesState(loadRefreshPreference());
    if (typeof navigator !== "undefined") {
      setIsOnline(navigator.onLine);
    }
    setHydrated(true);
  }, []);

  // Lightweight 60-second client ticker (ZERO API calls) to immediately purge matches
  // that just started or entered the <=5 min cutoff and recalculate Tickets del Día live
  useEffect(() => {
    if (!hydrated) return;
    const tz = state.settings.timezone || DEFAULT_TIMEZONE;

    const tickClock = () => {
      const currentMs = Date.now();
      setNowMs(currentMs);
      const nextToday = getDateKeyInTimezone(new Date(currentMs), tz);
      setClientTodayKey((prev) => (prev === nextToday ? prev : nextToday));
    };

    const intervalId = window.setInterval(tickClock, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        tickClock();
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [hydrated, state.settings.timezone]);

  // Persist user bankroll, history, and manual odds (isolated from refresh-pref and daily snapshots)
  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota issues
    }
  }, [state, hydrated]);

  // Countdown tick ONLY while manual refresh cooldown is active
  useEffect(() => {
    if (manualCooldownUntil <= 0) {
      setManualCooldownRemainingSec(0);
      return;
    }

    const updateRemaining = () => {
      const diffMs = manualCooldownUntil - Date.now();
      if (diffMs <= 0) {
        setManualCooldownRemainingSec(0);
        setManualCooldownUntil(0);
      } else {
        setManualCooldownRemainingSec(Math.ceil(diffMs / 1000));
      }
    };

    updateRemaining();
    const intervalId = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(intervalId);
  }, [manualCooldownUntil]);

  const setAutoRefreshMinutes = useCallback(
    (interval: AutoRefreshIntervalMinutes) => {
      setAutoRefreshMinutesState(interval);
      saveRefreshPreference(interval);
      if (interval !== 0) {
        setLowQuotaAutoDisabled(false);
      }
      const label = interval === 0 ? "Manual" : `cada ${interval} min`;
      showToast(`Actualización automática: ${label}`);
    },
    [showToast]
  );

  const refreshMarketData = useCallback(
    async (options?: { isManual?: boolean }) => {
      const isManual = Boolean(options?.isManual);

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        if (isManual) showToast("Sin conexión a internet");
        return;
      }

      if (isFetchingRef.current) return;

      // Enforce 3-minute cooldown ONLY between manual refreshes (so the first tap on ↻ always works)
      if (isManual && lastManualRefreshMsRef.current > 0) {
        const elapsed = Date.now() - lastManualRefreshMsRef.current;
        if (elapsed < MANUAL_REFRESH_COOLDOWN_MS) {
          const remainingSec = Math.ceil((MANUAL_REFRESH_COOLDOWN_MS - elapsed) / 1000);
          setManualCooldownUntil(lastManualRefreshMsRef.current + MANUAL_REFRESH_COOLDOWN_MS);
          // Even during cooldown, refresh the local clock to clean any newly started matches immediately
          setNowMs(Date.now());
          showToast(
            `Tickets filtrados al minuto · Espera ${formatCooldownToast(remainingSec)} para consultar API`
          );
          return;
        }
      }

      isFetchingRef.current = true;
      const tz = state.settings.timezone || DEFAULT_TIMEZONE;
      setRawMarket((prev) => ({ ...prev, loading: true, error: null }));

      try {
        const cacheBust = Date.now();
        const fetchInit: RequestInit | undefined = isManual
          ? { cache: "no-store" }
          : undefined;

        const matchesUrl = new URL("/api/matches", window.location.origin);
        matchesUrl.searchParams.set("tz", tz);
        if (isManual) {
          matchesUrl.searchParams.set("force", "1");
          matchesUrl.searchParams.set("_t", String(cacheBust));
        }

        const matchesRes = await fetch(matchesUrl.toString(), fetchInit);
        if (!matchesRes.ok) {
          throw new Error("No se pudo sincronizar los partidos del día.");
        }
        const matchesJson = (await matchesRes.json()) as MatchesApiResponse;

        const uniqueFootballLeagues = Array.from(
          new Set(
            matchesJson.matches
              .filter((m) => m.sport === "football")
              .map((m) => m.league)
          )
        ).slice(0, 8);

        const oddsUrl = new URL("/api/odds", window.location.origin);
        oddsUrl.searchParams.set("tz", tz);
        if (uniqueFootballLeagues.length > 0) {
          oddsUrl.searchParams.set("leagues", uniqueFootballLeagues.join(","));
        }
        if (isManual) {
          oddsUrl.searchParams.set("force", "1");
          oddsUrl.searchParams.set("_t", String(cacheBust));
        }

        const oddsRes = await fetch(oddsUrl.toString(), fetchInit);
        if (!oddsRes.ok) {
          throw new Error("No se pudieron sincronizar las cuotas del mercado.");
        }
        const oddsJson = (await oddsRes.json()) as OddsApiResponse;

        const fetchNowMs = Date.now();
        const nowIso = new Date(fetchNowMs).toISOString();
        lastFetchTimeMsRef.current = fetchNowMs;
        setNowMs(fetchNowMs);

        // Start 3-min manual cooldown after a successful manual refresh
        if (isManual) {
          lastManualRefreshMsRef.current = fetchNowMs;
          setManualCooldownUntil(fetchNowMs + MANUAL_REFRESH_COOLDOWN_MS);
        }

        // Low-quota protection: if The Odds API remaining credits drop below 50, force Manual mode
        const rawRemaining = oddsJson.diagnostics?.remainingQuota;
        if (rawRemaining !== undefined) {
          const remainingNum = Number(rawRemaining);
          if (Number.isFinite(remainingNum) && remainingNum < LOW_QUOTA_THRESHOLD) {
            setAutoRefreshMinutesState(0);
            saveRefreshPreference(0);
            setLowQuotaAutoDisabled(true);
          }
        }

        // Reconcile daily Peru-date odds snapshot using ONLY live API odds (never user manual overrides)
        const effectiveDateKey =
          matchesJson.date || oddsJson.date || getDateKeyInTimezone(new Date(fetchNowMs), tz);

        const baselineEvaluated = analyzeMatchesWithOdds(
          matchesJson.matches,
          oddsJson.oddsByMatch,
          oddsJson.oddsEntries,
          effectiveDateKey,
          tz,
          {},
          {},
          {},
          fetchNowMs
        );

        const freshApiOddsMap: Record<string, number> = {};
        for (const match of baselineEvaluated) {
          for (const sel of match.selections) {
            if (!sel.isSpecialEstimate && sel.odds > 1.01) {
              freshApiOddsMap[sel.selectionId] = sel.odds;
            }
          }
        }

        const computedMovements = reconcileDailyOddsSnapshot(
          effectiveDateKey,
          freshApiOddsMap,
          nowIso
        );
        setOddsMovements(computedMovements);

        setRawMarket({
          matchesJson,
          oddsJson,
          loading: false,
          error: null,
          fetchedAtIso: nowIso,
        });

        if (isManual) {
          const dropCount = Object.values(computedMovements).filter(
            (m) => m.isStrongDrop
          ).length;
          const timeLabel = formatLocalTime(nowIso, tz);
          showToast(
            dropCount > 0
              ? `Cuotas y tickets actualizados · ${timeLabel} · ${dropCount} Dropping Odds`
              : `Cuotas y tickets actualizados · ${timeLabel}`
          );
        }
      } catch (err) {
        setRawMarket((prev) => ({
          ...prev,
          loading: false,
          error: err instanceof Error ? err.message : "Error inesperado al cargar partidos",
        }));
      } finally {
        isFetchingRef.current = false;
      }
    },
    [state.settings.timezone, showToast]
  );

  // Initial load on mount / timezone change
  useEffect(() => {
    void refreshMarketData();
  }, [refreshMarketData]);

  // Smart visibility-aware and online-aware auto-refresh scheduler
  useEffect(() => {
    if (!hydrated) return;

    let timerId: number | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (autoRefreshMinutes <= 0) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (typeof navigator !== "undefined" && !navigator.onLine) return;

      const intervalMs = autoRefreshMinutes * 60 * 1000;
      const elapsed =
        lastFetchTimeMsRef.current > 0 ? Date.now() - lastFetchTimeMsRef.current : 0;

      if (lastFetchTimeMsRef.current > 0 && elapsed >= intervalMs) {
        void refreshMarketData({ isManual: false }).then(() => {
          scheduleNext();
        });
        return;
      }

      const waitMs = Math.max(5_000, intervalMs - elapsed);
      timerId = window.setTimeout(() => {
        if (
          document.visibilityState === "visible" &&
          (typeof navigator === "undefined" || navigator.onLine)
        ) {
          void refreshMarketData({ isManual: false }).then(() => {
            scheduleNext();
          });
        }
      }, waitMs);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        scheduleNext();
      } else {
        clearTimer();
      }
    };

    const handleOnline = () => {
      setIsOnline(true);
      scheduleNext();
    };

    const handleOffline = () => {
      setIsOnline(false);
      clearTimer();
    };

    scheduleNext();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      clearTimer();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [hydrated, autoRefreshMinutes, refreshMarketData]);

  const analyzeMatchOnDemand = useCallback(
    async (match: MatchWithAnalysis) => {
      if (analyzingMatchIds[match.id]) return;

      setAnalyzingMatchIds((prev) => ({ ...prev, [match.id]: true }));
      try {
        const fixtureParam = encodeURIComponent(match.externalId || match.id);
        const url = new URL(
          `/api/matches/${fixtureParam}/analyze`,
          window.location.origin
        );
        url.searchParams.set("matchId", match.id);
        url.searchParams.set("home", match.homeTeam);
        url.searchParams.set("away", match.awayTeam);
        url.searchParams.set("sport", match.sport);

        const res = await fetch(url.toString());
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as MatchAnalyzeApiResponse;

        setOnDemandAnalyses((prev) => ({
          ...prev,
          [match.id]: data,
        }));

        if (data.oddsEntry && data.oddsEntry.outcomes.length > 0) {
          showToast(
            `Cuotas cargadas (${data.oddsEntry.bookmakerLabel}) · Listo para tickets y calculadora`
          );
        } else if (data.prediction) {
          showToast("Predicción de API-Football cargada · Ingresa tu cuota Betano");
        } else {
          showToast(
            data.notice || "Análisis listo · Ingresa tu cuota Betano para calcular"
          );
        }
      } catch {
        showToast("Panel abierto · Ingresa tu cuota de Betano para calcular al instante");
      } finally {
        setAnalyzingMatchIds((prev) => ({ ...prev, [match.id]: false }));
      }
    },
    [analyzingMatchIds, showToast]
  );

  // Reactively re-evaluate all matches whenever raw API data, 60s clock, movements, on-demand analyses, or user Betano odds change
  const marketData = useMemo<MarketDataState>(() => {
    const { matchesJson, oddsJson, loading, error, fetchedAtIso } = rawMarket;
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
    const effectiveNowMs = nowMs > 0 ? nowMs : Date.now();
    const analyzed = analyzeMatchesWithOdds(
      matchesJson.matches,
      oddsJson.oddsByMatch,
      oddsJson.oddsEntries,
      effectiveDateKey,
      tz,
      state.customOddsOverrides,
      onDemandAnalyses,
      oddsMovements,
      effectiveNowMs
    );

    const isLive = matchesJson.source === "live" || oddsJson.source === "live";
    const upcomingOnly = analyzed.filter((m) => m.isPreMatch);
    const liveOrFinishedCount = analyzed.length - upcomingOnly.length;

    const betanoCount = upcomingOnly.filter((m) => m.oddsSource === "betano").length;
    const referenceCount = upcomingOnly.filter((m) => m.oddsSource === "reference").length;
    const withoutOddsCount = upcomingOnly.filter((m) => !m.hasOdds).length;
    const todayCount = upcomingOnly.filter((m) => m.dayLabel === "Hoy").length;
    const tomorrowCount = upcomingOnly.filter((m) => m.dayLabel === "Mañana").length;
    const strongDropMatchCount = upcomingOnly.filter((m) => m.droppingOddsCount > 0).length;
    const strongDropSelectionCount = upcomingOnly.reduce(
      (sum, m) => sum + m.droppingOddsCount,
      0
    );

    return {
      matches: analyzed,
      loading,
      error,
      source: isLive ? "live" : "mock",
      dateKey: effectiveDateKey,
      updatedAt: fetchedAtIso || oddsJson.updatedAt || matchesJson.updatedAt,
      notice: matchesJson.notice || oddsJson.notice || null,
      diagnostics: {
        upcomingPreMatchCount: upcomingOnly.length,
        liveOrFinishedCount,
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
        strongDropSelectionCount,
        strongDropMatchCount,
        lowQuotaAutoDisabled,
        matchesApi: matchesJson.diagnostics,
        oddsApi: oddsJson.diagnostics,
      },
    };
  }, [
    rawMarket,
    nowMs,
    state.settings.timezone,
    state.customOddsOverrides,
    onDemandAnalyses,
    oddsMovements,
    lowQuotaAutoDisabled,
  ]);

  const slipSelections = useMemo<EvaluatedSelection[]>(() => {
    if (slipSelectionIds.length === 0) return [];
    const lookup = new Map<string, EvaluatedSelection>();
    for (const m of marketData.matches) {
      if (!m.isPreMatch) continue;
      for (const s of m.selections) {
        lookup.set(s.selectionId, s);
      }
    }
    return slipSelectionIds
      .map((id) => lookup.get(id))
      .filter((s): s is EvaluatedSelection => Boolean(s));
  }, [slipSelectionIds, marketData.matches]);

  const setCustomOdds = useCallback((selectionId: string, odds: number | null) => {
    setState((prev) => {
      const nextOverrides = { ...prev.customOddsOverrides };
      if (odds === null || !Number.isFinite(odds) || odds <= 1.02) {
        delete nextOverrides[selectionId];
      } else {
        nextOverrides[selectionId] = Number(odds.toFixed(2));
      }
      return {
        ...prev,
        customOddsOverrides: nextOverrides,
      };
    });
  }, []);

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

  const toggleNoRepeatMatches = useCallback(
    (enabled?: boolean) => {
      setState((prev) => {
        const next =
          typeof enabled === "boolean" ? enabled : !prev.settings.noRepeatMatches;
        return {
          ...prev,
          settings: {
            ...prev.settings,
            noRepeatMatches: next,
          },
        };
      });
    },
    []
  );

  const resetPaperAccount = useCallback(
    (newBalance = 1000) => {
      const clean = Math.max(10, roundMoney(newBalance));
      setState((prev) => ({
        ...prev,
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
          ...prev,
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
            ...prev,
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
          ...prev,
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
          ...prev,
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
      nowMs,
      settings: state.settings,
      activeBalance,
      activeInitialBalance,
      budget,
      history: state.history,
      dailyStatus,
      marketData,
      slipSelections,
      customOddsOverrides: state.customOddsOverrides,
      analyzingMatchIds,
      autoRefreshMinutes,
      manualCooldownRemainingSec,
      isOnline,
      toastMessage,
      clearToast,
      showToast,
      updateBankroll,
      updateRiskProfile,
      updateStopLimits,
      toggleSimulationMode,
      toggleIncludeReferenceOdds,
      toggleNoRepeatMatches,
      setAutoRefreshMinutes,
      setCustomOdds,
      analyzeMatchOnDemand,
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
      nowMs,
      state.settings,
      state.history,
      state.customOddsOverrides,
      activeBalance,
      activeInitialBalance,
      budget,
      dailyStatus,
      marketData,
      slipSelections,
      analyzingMatchIds,
      autoRefreshMinutes,
      manualCooldownRemainingSec,
      isOnline,
      toastMessage,
      clearToast,
      showToast,
      updateBankroll,
      updateRiskProfile,
      updateStopLimits,
      toggleSimulationMode,
      toggleIncludeReferenceOdds,
      toggleNoRepeatMatches,
      setAutoRefreshMinutes,
      setCustomOdds,
      analyzeMatchOnDemand,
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
