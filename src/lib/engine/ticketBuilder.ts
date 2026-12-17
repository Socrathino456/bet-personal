import { isMatchUpcomingPreMatch } from "@/lib/formatters";
import type {
  EvaluatedSelection,
  GeneratedTicket,
  MarketType,
  MatchWithAnalysis,
  RiskConfig,
  RiskProfile,
  TicketSingleAllocation,
} from "@/types/betting";

export const RISK_CONFIGS: Record<RiskProfile, RiskConfig> = {
  conservador: {
    id: "conservador",
    label: "Conservador",
    description: "Protege el capital con stakes pequeños y enfoque en alta probabilidad.",
    baseUnitPct: 0.015,
    dailyCapPct: 0.06,
    kellyMultiplier: 0.2,
    maxSingleStakePct: 0.025,
    defaultStopLossPct: 6,
    defaultStopWinPct: 10,
  },
  moderado: {
    id: "moderado",
    label: "Moderado",
    description: "Balance óptimo entre crecimiento compuesto y control de varianza.",
    baseUnitPct: 0.025,
    dailyCapPct: 0.1,
    kellyMultiplier: 0.3,
    maxSingleStakePct: 0.04,
    defaultStopLossPct: 10,
    defaultStopWinPct: 18,
  },
  agresivo: {
    id: "agresivo",
    label: "Agresivo",
    description: "Mayor exposición en apuestas EV+ para acelerar el retorno del bankroll.",
    baseUnitPct: 0.04,
    dailyCapPct: 0.15,
    kellyMultiplier: 0.45,
    maxSingleStakePct: 0.06,
    defaultStopLossPct: 15,
    defaultStopWinPct: 30,
  },
};

export interface BankrollBudgetMetrics {
  balance: number;
  baseUnit: number;
  dailyCap: number;
  remainingDailyCap: number;
  stopLossAmount: number;
  stopWinAmount: number;
  riskConfig: RiskConfig;
}

export function roundMoney(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 100) / 100;
}

export function computeBankrollMetrics(
  balance: number,
  riskProfile: RiskProfile,
  stakedToday = 0,
  stopLossPct?: number,
  stopWinPct?: number
): BankrollBudgetMetrics {
  const safeBalance = Math.max(0, balance);
  const riskConfig = RISK_CONFIGS[riskProfile];
  const baseUnit = roundMoney(safeBalance * riskConfig.baseUnitPct);
  const dailyCap = roundMoney(safeBalance * riskConfig.dailyCapPct);
  const remainingDailyCap = roundMoney(Math.max(0, dailyCap - Math.max(0, stakedToday)));
  const effectiveStopLossPct = stopLossPct ?? riskConfig.defaultStopLossPct;
  const effectiveStopWinPct = stopWinPct ?? riskConfig.defaultStopWinPct;

  return {
    balance: safeBalance,
    baseUnit,
    dailyCap,
    remainingDailyCap,
    stopLossAmount: roundMoney(safeBalance * (effectiveStopLossPct / 100)),
    stopWinAmount: roundMoney(safeBalance * (effectiveStopWinPct / 100)),
    riskConfig,
  };
}

export function computeFractionalKelly(
  estimatedProb: number,
  odds: number,
  kellyMultiplier: number,
  maxFraction: number
): number {
  const b = odds - 1;
  if (b <= 0 || estimatedProb <= 0 || estimatedProb >= 1) return 0;
  const q = 1 - estimatedProb;
  const fullKelly = (b * estimatedProb - q) / b;
  if (fullKelly <= 0) return 0;
  return Math.min(maxFraction, fullKelly * kellyMultiplier);
}

/**
 * Picks selections across distinct matches while encouraging varied market types
 * (so tickets don't repeat only 1X2 winner picks).
 */
function pickDiverseMatchSelections(
  candidates: EvaluatedSelection[],
  count: number,
  preferredMarketsOrder: MarketType[] = [],
  excludedSelectionIds: Set<string> = new Set()
): EvaluatedSelection[] {
  const picked: EvaluatedSelection[] = [];
  const usedMatches = new Set<string>();
  const usedMarketCounts = new Map<MarketType, number>();

  // First pass: satisfy preferred market slots in order
  for (const preferredMarket of preferredMarketsOrder) {
    if (picked.length >= count) break;
    const found = candidates.find(
      (c) =>
        c.marketType === preferredMarket &&
        !excludedSelectionIds.has(c.selectionId) &&
        !usedMatches.has(c.matchId)
    );
    if (found) {
      picked.push(found);
      usedMatches.add(found.matchId);
      usedMarketCounts.set(found.marketType, (usedMarketCounts.get(found.marketType) ?? 0) + 1);
    }
  }

  // Second pass: prefer unseen market types to avoid repetitive 1X2 tickets
  for (const item of candidates) {
    if (picked.length >= count) break;
    if (excludedSelectionIds.has(item.selectionId)) continue;
    if (usedMatches.has(item.matchId)) continue;
    const seenCount = usedMarketCounts.get(item.marketType) ?? 0;
    if (seenCount >= 1) continue;
    picked.push(item);
    usedMatches.add(item.matchId);
    usedMarketCounts.set(item.marketType, seenCount + 1);
  }

  // Third pass: fill any remaining slots with best unique-match picks
  for (const item of candidates) {
    if (picked.length >= count) break;
    if (excludedSelectionIds.has(item.selectionId)) continue;
    if (usedMatches.has(item.matchId)) continue;
    picked.push(item);
    usedMatches.add(item.matchId);
  }

  return picked;
}

export const BANKER_MIN_PROBABILITY = 0.8;
export const MAX_REPEATED_MATCH_EXPOSURE_PCT = 0.04; // 4% max combined exposure on any repeated match

const HIGH_VARIANCE_MARKETS: ReadonlySet<MarketType> = new Set([
  "btts",
  "corners",
  "cards",
  "shots_on_target",
  "spreads",
]);

/**
 * Only low-variance selections with estimatedProb >= 80% qualify for the controlled
 * Banker exception when strict diversification is relaxed.
 * High-variance markets (BTTS, Cards, Corners, Shots on Target, Spreads, Football Over 2.5+)
 * are NEVER allowed to repeat across tickets.
 */
export function isEligibleBankerSelection(sel: EvaluatedSelection): boolean {
  if (sel.isSpecialEstimate) return false;
  if (sel.estimatedProb < BANKER_MIN_PROBABILITY) return false;
  if (HIGH_VARIANCE_MARKETS.has(sel.marketType)) return false;

  if (sel.marketType === "double_chance") return true;
  if (sel.marketType === "h2h") return sel.side !== "draw";
  if (sel.marketType === "totals") {
    if (sel.sport === "football") {
      if (sel.side === "over" && (sel.point ?? 2.5) <= 1.5) return true;
      if (sel.side === "under" && (sel.point ?? 2.5) >= 3.5) return true;
      return false;
    }
    return true;
  }
  return false;
}

export interface TicketGenerationOptions {
  includeReferenceOdds?: boolean;
  /** Default true: strictly forbids repeating any matchId across Ticket A, B, and C */
  noRepeatMatches?: boolean;
  nowMs?: number;
}

export interface TicketGenerationResult {
  tickets: GeneratedTicket[];
  totalAllocatedStake: number;
  budget: BankrollBudgetMetrics;
  usedHighProbFallback: boolean;
  eligibleMatchCount: number;
  betanoMatchCount: number;
  referenceMatchCount: number;
  strictNoRepeat: boolean;
  repeatedMatchIds: string[];
  repeatedMatchCount: number;
  repeatedBankerSelectionId: string | null;
  repeatedMatchExposurePct: number | null;
}

/**
 * Generates up to 3 independent tickets prioritizing 1. Football -> 2. NBA:
 * - Strictly excludes any match already started, starting within <= 5 minutes, or non-scheduled.
 * - Default (noRepeatMatches = true): ZERO repeated matchIds across Ticket A, B, and C
 *   (no duplicate picks and no correlated markets from the same match).
 * - Controlled Banker exception (only when noRepeatMatches = false): allows at most 1 repeated
 *   low-variance selection with estimatedProb >= 80% across max 2 tickets, capping combined
 *   exposure on that match at <= 4% of total bankroll.
 */
export function generateDailyTickets(
  analyzedMatches: MatchWithAnalysis[],
  balance: number,
  riskProfile: RiskProfile,
  stakedToday = 0,
  options: TicketGenerationOptions = {}
): TicketGenerationResult {
  const includeReferenceOdds = options.includeReferenceOdds ?? true;
  const strictNoRepeat = options.noRepeatMatches ?? true;
  const effectiveNowMs = options.nowMs ?? Date.now();
  const budget = computeBankrollMetrics(balance, riskProfile, stakedToday);
  const { riskConfig, remainingDailyCap } = budget;

  // Strict pre-match gate: NEVER include started, imminent (<= 5 min), live, finished, postponed, or cancelled matches
  const upcomingPreMatch = analyzedMatches.filter(
    (m) => m.isPreMatch && isMatchUpcomingPreMatch(m, effectiveNowMs)
  );

  // Strict Priority: use Football + NBA first; only fall back to "other" if Football+NBA have 0 odds
  const primaryMatches = upcomingPreMatch.filter(
    (m) => m.sport === "football" || m.sport === "basketball"
  );
  const poolMatches =
    primaryMatches.some((m) => m.hasOdds) ? primaryMatches : upcomingPreMatch;

  const betanoMatches = poolMatches.filter((m) => m.oddsSource === "betano" && m.hasOdds);
  const referenceMatches = poolMatches.filter(
    (m) => m.oddsSource === "reference" && m.hasOdds
  );

  const eligibleMatches = includeReferenceOdds
    ? [...betanoMatches, ...referenceMatches]
    : betanoMatches;

  const allSelections = eligibleMatches.flatMap((m) => m.selections);
  const liveOddsSelections = allSelections.filter((s) => !s.isSpecialEstimate);

  if (allSelections.length === 0 || balance <= 0) {
    return {
      tickets: [],
      totalAllocatedStake: 0,
      budget,
      usedHighProbFallback: false,
      eligibleMatchCount: eligibleMatches.length,
      betanoMatchCount: betanoMatches.length,
      referenceMatchCount: referenceMatches.length,
      strictNoRepeat,
      repeatedMatchIds: [],
      repeatedMatchCount: 0,
      repeatedBankerSelectionId: null,
      repeatedMatchExposurePct: null,
    };
  }

  // Cross-ticket diversification registries
  const usedMatchIdsAcrossTickets = new Set<string>();
  const usedSelectionIdsAcrossTickets = new Set<string>();
  const matchStakeExposure = new Map<string, number>();
  const maxRepeatedMatchExposure = roundMoney(balance * MAX_REPEATED_MATCH_EXPOSURE_PCT);

  let repeatedBankerMatchId: string | null = null;
  let repeatedBankerSelectionId: string | null = null;

  // Weight Football highest (Priority 1), then NBA (Priority 2), plus slight Betano direct bonus
  const priorityScoreBonus = (s: EvaluatedSelection) => {
    const sportBonus = s.sport === "football" ? 0.045 : s.sport === "basketball" ? 0.02 : -0.05;
    const bookBonus = s.oddsSource === "betano" ? 0.015 : 0;
    return sportBonus + bookBonus;
  };

  const hasStrictValueBets = liveOddsSelections.some((s) => s.isValueBet);
  const effectiveBudget = remainingDailyCap > 0 ? remainingDailyCap : budget.dailyCap;

  const ticketABudgetMax = effectiveBudget * 0.5;
  const ticketBBudgetMax = effectiveBudget * 0.3;
  const ticketCBudgetMax = effectiveBudget * 0.2;

  const tickets: GeneratedTicket[] = [];
  const basePool = liveOddsSelections.length > 0 ? liveOddsSelections : allSelections;

  // ---------------------------------------------------------------------------
  // TICKET A — Seguras / Base (Fútbol + NBA): Double Chance, Over 1.5, NBA Totals, solid anchors
  // ---------------------------------------------------------------------------
  const safePool = [...basePool]
    .filter((s) => s.odds >= 1.14 && s.odds <= 2.15 && s.estimatedProb >= 0.55)
    .sort((a, b) => {
      const safeMarketBonus = (s: EvaluatedSelection) => {
        if (s.marketType === "double_chance") return 0.06;
        if (
          s.marketType === "totals" &&
          (s.point === 1.5 || s.point === 3.5 || s.sport === "basketball")
        ) {
          return 0.05;
        }
        return 0;
      };
      const scoreA =
        a.estimatedProb * 1.18 +
        Math.max(-0.06, a.expectedValue) * 0.75 +
        priorityScoreBonus(a) +
        safeMarketBonus(a);
      const scoreB =
        b.estimatedProb * 1.18 +
        Math.max(-0.06, b.expectedValue) * 0.75 +
        priorityScoreBonus(b) +
        safeMarketBonus(b);
      return scoreB - scoreA;
    });

  // Allocate Ticket A leg count proportionally so B and C get distinct, independent matches
  const targetSafeCount =
    eligibleMatches.length >= 6
      ? 3
      : eligibleMatches.length === 5
        ? 2
        : 1;

  const safeCandidates =
    safePool.length > 0
      ? safePool
      : [...basePool].sort((a, b) => b.estimatedProb - a.estimatedProb);

  const safePicks: EvaluatedSelection[] = [];
  const usedSafeMatches = new Set<string>();

  const footballSafe = safeCandidates.filter((s) => s.sport === "football");
  const nbaSafe = safeCandidates.filter((s) => s.sport === "basketball");

  const footballPickedA = pickDiverseMatchSelections(
    footballSafe,
    nbaSafe.length > 0 && targetSafeCount >= 2 ? targetSafeCount - 1 : targetSafeCount,
    ["double_chance", "totals", "h2h"]
  );
  footballPickedA.forEach((p) => {
    safePicks.push(p);
    usedSafeMatches.add(p.matchId);
  });

  if (safePicks.length < targetSafeCount && nbaSafe.length > 0) {
    const nbaPick =
      nbaSafe.find((s) => s.marketType === "totals" && !usedSafeMatches.has(s.matchId)) ??
      nbaSafe.find((s) => !usedSafeMatches.has(s.matchId));
    if (nbaPick) {
      safePicks.push(nbaPick);
      usedSafeMatches.add(nbaPick.matchId);
    }
  }

  for (const c of safeCandidates) {
    if (safePicks.length >= targetSafeCount) break;
    if (usedSafeMatches.has(c.matchId)) continue;
    safePicks.push(c);
    usedSafeMatches.add(c.matchId);
  }

  let ticketARef: GeneratedTicket | null = null;

  if (safePicks.length > 0) {
    const isFallbackA = !safePicks.some((p) => p.isValueBet);

    const rawAllocations = safePicks.map((sel) => {
      const kellyF = computeFractionalKelly(
        sel.estimatedProb,
        sel.odds,
        riskConfig.kellyMultiplier,
        riskConfig.maxSingleStakePct
      );
      const appliedFraction = kellyF > 0 ? kellyF : riskConfig.baseUnitPct * 0.72;
      const rawStake = balance * appliedFraction;
      return { sel, appliedFraction, rawStake };
    });

    const rawTotalA = rawAllocations.reduce((sum, item) => sum + item.rawStake, 0);
    const scaleA =
      rawTotalA > ticketABudgetMax && rawTotalA > 0 ? ticketABudgetMax / rawTotalA : 1;

    const singleAllocations: TicketSingleAllocation[] = rawAllocations.map(
      ({ sel, appliedFraction, rawStake }) => {
        const stake = Math.max(1, roundMoney(rawStake * scaleA));
        const potentialReturn = roundMoney(stake * sel.odds);
        const netProfit = roundMoney(potentialReturn - stake);
        return {
          selection: { ...sel, isRepeatedBanker: false },
          stake,
          potentialReturn,
          netProfit,
          kellyFraction: appliedFraction * scaleA,
        };
      }
    );

    singleAllocations.forEach((alloc) => {
      usedMatchIdsAcrossTickets.add(alloc.selection.matchId);
      usedSelectionIdsAcrossTickets.add(alloc.selection.selectionId);
      matchStakeExposure.set(
        alloc.selection.matchId,
        roundMoney((matchStakeExposure.get(alloc.selection.matchId) ?? 0) + alloc.stake)
      );
    });

    const totalStakeA = roundMoney(singleAllocations.reduce((s, a) => s + a.stake, 0));
    const totalReturnA = roundMoney(
      singleAllocations.reduce((s, a) => s + a.potentialReturn, 0)
    );
    const totalNetProfitA = roundMoney(totalReturnA - totalStakeA);
    const weightedAvgOddsA =
      totalStakeA > 0
        ? Math.round((totalReturnA / totalStakeA) * 100) / 100
        : safePicks[0].odds;
    const avgConfidenceA = Math.round(
      safePicks.reduce((s, p) => s + p.confidenceScore, 0) / safePicks.length
    );
    const avgEvA =
      Math.round(
        (safePicks.reduce((s, p) => s + p.expectedValue, 0) / safePicks.length) * 1000
      ) / 10;

    ticketARef = {
      id: "ticket-a-safe-singles",
      code: "A",
      type: "safe_singles",
      title: "Ticket A — Seguras / Base",
      subtitle: `${safePicks.length} ${safePicks.length === 1 ? "simple" : "simples"} (Doble Op., Goles, Totales NBA y favoritos)`,
      selections: singleAllocations.map((a) => a.selection),
      singleAllocations,
      combinedOdds: weightedAvgOddsA,
      stake: totalStakeA,
      potentialReturn: totalReturnA,
      netProfit: totalNetProfitA,
      confidencePct: avgConfidenceA,
      expectedValuePct: avgEvA,
      kellyFractionUsed:
        balance > 0 ? Math.round((totalStakeA / balance) * 1000) / 10 : 0,
      fallbackMode: isFallbackA,
      tagLabel: isFallbackA ? "Alta Probabilidad" : "Value EV+",
      rationale:
        "Prioriza Fútbol y NBA usando mercados de alta probabilidad (Doble Oportunidad, goles o totales) en partidos independientes para cuidar el bankroll.",
    };
    tickets.push(ticketARef);
  }

  // ---------------------------------------------------------------------------
  // TICKET B — Combinada Variada (2 a 3 selecciones en partidos distintos a Ticket A)
  // ---------------------------------------------------------------------------
  const unusedMatchesAfterA = eligibleMatches.filter(
    (m) => !usedMatchIdsAcrossTickets.has(m.id)
  );

  // Identify optional Banker >=80% candidate from Ticket A ONLY when strictNoRepeat is OFF
  let optionalBankerFromA: EvaluatedSelection | null = null;
  if (!strictNoRepeat && ticketARef?.singleAllocations) {
    const eligibleBankers = ticketARef.singleAllocations
      .filter((alloc) => {
        if (!isEligibleBankerSelection(alloc.selection)) return false;
        const alreadyExposed = matchStakeExposure.get(alloc.selection.matchId) ?? 0;
        const remainingRoom = roundMoney(maxRepeatedMatchExposure - alreadyExposed);
        return remainingRoom >= 1;
      })
      .sort((a, b) => b.selection.estimatedProb - a.selection.estimatedProb);

    optionalBankerFromA = eligibleBankers[0]?.selection ?? null;
  }

  const unusedBasePoolForB = basePool.filter(
    (s) =>
      !usedMatchIdsAcrossTickets.has(s.matchId) &&
      !usedSelectionIdsAcrossTickets.has(s.selectionId)
  );

  const canBuildParlayWithFreshOnly = unusedMatchesAfterA.length >= 2;
  const canBuildParlayWithBanker =
    !strictNoRepeat && optionalBankerFromA !== null && unusedMatchesAfterA.length >= 1;

  if (canBuildParlayWithFreshOnly || canBuildParlayWithBanker) {
    const parlayCandidates = [...unusedBasePoolForB]
      .filter((s) => s.odds >= 1.24 && s.odds <= 2.35 && s.estimatedProb >= 0.48)
      .sort((a, b) => {
        const scoreA =
          a.estimatedProb * 0.92 +
          Math.max(-0.07, a.expectedValue) * 1.0 +
          priorityScoreBonus(a);
        const scoreB =
          b.estimatedProb * 0.92 +
          Math.max(-0.07, b.expectedValue) * 1.0 +
          priorityScoreBonus(b);
        return scoreB - scoreA;
      });

    const effectiveParlayPool =
      parlayCandidates.length >= 2
        ? parlayCandidates
        : [...unusedBasePoolForB].sort((a, b) => b.estimatedProb - a.estimatedProb);

    // Reserve 1 unused match for Ticket C whenever >= 3 unused matches remain after A
    const maxFreshLegsForB =
      unusedMatchesAfterA.length >= 4
        ? 3
        : unusedMatchesAfterA.length === 3
          ? 2
          : unusedMatchesAfterA.length === 2
            ? !strictNoRepeat && optionalBankerFromA
              ? 1
              : 2
            : 1;

    // Decide whether to activate the single Banker >=80% exception (only when strictNoRepeat === false)
    const strongUnusedMatchesCount = new Set(
      effectiveParlayPool
        .filter((s) => s.estimatedProb >= 0.58 || s.isValueBet)
        .map((s) => s.matchId)
    ).size;

    const shouldUseBankerInB =
      !strictNoRepeat &&
      optionalBankerFromA !== null &&
      (unusedMatchesAfterA.length < 3 ||
        strongUnusedMatchesCount < 2 ||
        optionalBankerFromA.estimatedProb >= BANKER_MIN_PROBABILITY);

    const parlayPicks: EvaluatedSelection[] = [];
    const usedParlayMatches = new Set<string>();
    const usedParlayMarkets = new Set<MarketType>();

    let usedBankerInThisParlay = false;
    if (shouldUseBankerInB && optionalBankerFromA) {
      parlayPicks.push({ ...optionalBankerFromA, isRepeatedBanker: true });
      usedParlayMatches.add(optionalBankerFromA.matchId);
      usedParlayMarkets.add(optionalBankerFromA.marketType);
      usedBankerInThisParlay = true;
    }

    const targetTotalLegsB = Math.min(
      3,
      maxFreshLegsForB + (usedBankerInThisParlay ? 1 : 0)
    );

    // Leg 1 (fresh): Football Goals or BTTS
    const goalsOrBttsLeg = effectiveParlayPool.find(
      (s) =>
        s.sport === "football" &&
        (s.marketType === "totals" || s.marketType === "btts") &&
        !usedParlayMatches.has(s.matchId) &&
        !usedParlayMarkets.has(s.marketType)
    );
    if (goalsOrBttsLeg && parlayPicks.length < targetTotalLegsB) {
      parlayPicks.push({ ...goalsOrBttsLeg, isRepeatedBanker: false });
      usedParlayMatches.add(goalsOrBttsLeg.matchId);
      usedParlayMarkets.add(goalsOrBttsLeg.marketType);
    }

    // Leg 2 (fresh): Football Double Chance or H2H (different match & different market type)
    const resultOrDcLeg = effectiveParlayPool.find(
      (s) =>
        s.sport === "football" &&
        (s.marketType === "double_chance" || s.marketType === "h2h") &&
        !usedParlayMatches.has(s.matchId) &&
        !usedParlayMarkets.has(s.marketType)
    );
    if (resultOrDcLeg && parlayPicks.length < targetTotalLegsB) {
      parlayPicks.push({ ...resultOrDcLeg, isRepeatedBanker: false });
      usedParlayMatches.add(resultOrDcLeg.matchId);
      usedParlayMarkets.add(resultOrDcLeg.marketType);
    }

    // Leg 3 (fresh): Corners/Cards with real odds OR NBA (Spread / Totals / ML)
    const thirdDiverseLeg =
      effectiveParlayPool.find(
        (s) =>
          (s.marketType === "corners" || s.marketType === "cards") &&
          !usedParlayMatches.has(s.matchId)
      ) ??
      effectiveParlayPool.find(
        (s) =>
          s.sport === "basketball" &&
          (s.marketType === "spreads" || s.marketType === "totals" || s.marketType === "h2h") &&
          !usedParlayMatches.has(s.matchId)
      ) ??
      effectiveParlayPool.find(
        (s) => !usedParlayMatches.has(s.matchId) && !usedParlayMarkets.has(s.marketType)
      ) ??
      effectiveParlayPool.find((s) => !usedParlayMatches.has(s.matchId));

    if (thirdDiverseLeg && parlayPicks.length < targetTotalLegsB) {
      parlayPicks.push({ ...thirdDiverseLeg, isRepeatedBanker: false });
      usedParlayMatches.add(thirdDiverseLeg.matchId);
      usedParlayMarkets.add(thirdDiverseLeg.marketType);
    }

    // Fill remaining fresh legs up to targetTotalLegsB
    for (const c of effectiveParlayPool) {
      if (parlayPicks.length >= targetTotalLegsB) break;
      if (usedParlayMatches.has(c.matchId)) continue;
      parlayPicks.push({ ...c, isRepeatedBanker: false });
      usedParlayMatches.add(c.matchId);
    }

    const trimmedParlayPicks =
      parlayPicks.length === 3 &&
      parlayPicks.reduce((acc, s) => acc * s.odds, 1) > 6.2
        ? parlayPicks.slice(0, 2)
        : parlayPicks;

    if (trimmedParlayPicks.length >= 2) {
      const combinedOddsB =
        Math.round(trimmedParlayPicks.reduce((acc, s) => acc * s.odds, 1) * 100) / 100;
      const combinedProbB = trimmedParlayPicks.reduce(
        (acc, s) => acc * s.estimatedProb,
        1
      );
      const parlayEvB = combinedProbB * combinedOddsB - 1;
      const isFallbackB = parlayEvB < 0.01;

      const kellyParlay = computeFractionalKelly(
        combinedProbB,
        combinedOddsB,
        riskConfig.kellyMultiplier * 0.75,
        riskConfig.dailyCapPct * 0.3
      );

      let targetStakeB =
        kellyParlay > 0
          ? Math.min(ticketBBudgetMax, balance * kellyParlay)
          : Math.min(ticketBBudgetMax, balance * riskConfig.baseUnitPct * 0.65);

      const bankerLegInFinalB = trimmedParlayPicks.find((p) => p.isRepeatedBanker);
      let exposureCapApplied = false;

      // Enforce <= 4% total bankroll exposure cap on the repeated Banker match
      if (bankerLegInFinalB) {
        const prevExposure = matchStakeExposure.get(bankerLegInFinalB.matchId) ?? 0;
        const maxRemainingForMatch = roundMoney(
          Math.max(0, maxRepeatedMatchExposure - prevExposure)
        );
        if (targetStakeB > maxRemainingForMatch) {
          targetStakeB = maxRemainingForMatch;
          exposureCapApplied = true;
        }
      }

      const stakeB = bankerLegInFinalB
        ? roundMoney(targetStakeB)
        : Math.max(1, roundMoney(targetStakeB));

      if (stakeB >= 1) {
        const potentialReturnB = roundMoney(stakeB * combinedOddsB);
        const netProfitB = roundMoney(potentialReturnB - stakeB);
        const confidenceB = Math.round(
          Math.min(86, Math.max(34, combinedProbB * 115 + Math.max(0, parlayEvB) * 35))
        );

        // If Banker exception was used, propagate isRepeatedBanker badge back onto Ticket A as well
        if (bankerLegInFinalB) {
          repeatedBankerMatchId = bankerLegInFinalB.matchId;
          repeatedBankerSelectionId = bankerLegInFinalB.selectionId;
          if (ticketARef) {
            ticketARef.selections = ticketARef.selections.map((s) =>
              s.selectionId === bankerLegInFinalB.selectionId
                ? { ...s, isRepeatedBanker: true }
                : s
            );
            if (ticketARef.singleAllocations) {
              ticketARef.singleAllocations = ticketARef.singleAllocations.map((alloc) =>
                alloc.selection.selectionId === bankerLegInFinalB.selectionId
                  ? {
                      ...alloc,
                      selection: { ...alloc.selection, isRepeatedBanker: true },
                    }
                  : alloc
              );
            }
          }
        }

        trimmedParlayPicks.forEach((leg) => {
          usedMatchIdsAcrossTickets.add(leg.matchId);
          usedSelectionIdsAcrossTickets.add(leg.selectionId);
          matchStakeExposure.set(
            leg.matchId,
            roundMoney((matchStakeExposure.get(leg.matchId) ?? 0) + stakeB)
          );
        });

        tickets.push({
          id: "ticket-b-balanced-parlay",
          code: "B",
          type: "balanced_parlay",
          title: "Ticket B — Combinada Variada",
          subtitle: bankerLegInFinalB
            ? `Parlay de ${trimmedParlayPicks.length} selecciones (incluye 1 Banker ≥80% · tope 4% bankroll)`
            : `Parlay de ${trimmedParlayPicks.length} partidos independientes sin correlación`,
          selections: trimmedParlayPicks,
          combinedOdds: combinedOddsB,
          stake: stakeB,
          potentialReturn: potentialReturnB,
          netProfit: netProfitB,
          confidencePct: confidenceB,
          expectedValuePct: Math.round(parlayEvB * 1000) / 10,
          kellyFractionUsed:
            balance > 0 ? Math.round((stakeB / balance) * 1000) / 10 : 0,
          fallbackMode: isFallbackB,
          tagLabel: isFallbackB ? "Alta Probabilidad" : "Value EV+",
          rationale: bankerLegInFinalB
            ? exposureCapApplied
              ? "Usa 1 Banker ≥80% de baja varianza junto a partidos distintos; el stake fue ajustado automáticamente para no superar el 4% de exposición total en ese encuentro."
              : "Combina 1 Banker ≥80% de baja varianza con partidos independientes respetando el tope máximo del 4% de exposición por partido."
            : "Combina distintos tipos de mercado (Goles/BTTS + Doble Oportunidad/Resultado + NBA o Especiales) en partidos 100% independientes del Ticket A.",
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // TICKET C — Especiales / Valor (EV+): STRICTLY fresh matchId (NEVER repeats A or B)
  // ---------------------------------------------------------------------------
  const isSpecialValueMarket = (s: EvaluatedSelection) =>
    s.marketType === "btts" ||
    s.marketType === "corners" ||
    s.marketType === "cards" ||
    s.marketType === "shots_on_target" ||
    (s.marketType === "totals" &&
      s.sport === "football" &&
      s.side === "over" &&
      (s.point ?? 0) >= 2.5);

  // Only selections from matches NOT used in Ticket A or Ticket B
  const unusedLiveForC = liveOddsSelections.filter(
    (s) => !usedMatchIdsAcrossTickets.has(s.matchId)
  );
  const unusedAllForC = allSelections.filter(
    (s) => !usedMatchIdsAcrossTickets.has(s.matchId)
  );
  const unusedBaseForC = basePool.filter(
    (s) => !usedMatchIdsAcrossTickets.has(s.matchId)
  );

  // 1. Live-odds EV+ in special/goals markets on an unused match
  const liveSpecialEv = [...unusedLiveForC]
    .filter((s) => isSpecialValueMarket(s) && s.isValueBet)
    .sort((a, b) => b.expectedValue - a.expectedValue);

  // 2. Live-odds strong candidate in special/goals markets on an unused match
  const liveSpecialStrong = [...unusedLiveForC]
    .filter((s) => isSpecialValueMarket(s) && s.odds >= 1.55)
    .sort(
      (a, b) =>
        b.estimatedProb * 0.7 +
        b.expectedValue * 1.3 +
        priorityScoreBonus(b) -
        (a.estimatedProb * 0.7 + a.expectedValue * 1.3 + priorityScoreBonus(a))
    );

  // 3. Statistical Special Estimate on an unused football match
  const projectedSpecialStrong = [...unusedAllForC]
    .filter(
      (s) =>
        s.sport === "football" &&
        s.isSpecialEstimate &&
        (s.marketType === "corners" ||
          s.marketType === "cards" ||
          s.marketType === "shots_on_target" ||
          s.marketType === "btts") &&
        s.estimatedProb >= 0.54
    )
    .sort((a, b) => b.estimatedProb - a.estimatedProb);

  // 4. General EV+ or best remaining pick on an unused match
  const generalFallback = [...unusedBaseForC]
    .filter((s) => s.odds >= 1.65)
    .sort((a, b) => b.expectedValue - a.expectedValue || b.estimatedProb - a.estimatedProb);

  const valuePick =
    liveSpecialEv[0] ??
    liveSpecialStrong[0] ??
    projectedSpecialStrong[0] ??
    generalFallback[0] ??
    unusedBaseForC[0];

  if (valuePick) {
    const cleanValuePick: EvaluatedSelection = { ...valuePick, isRepeatedBanker: false };
    const isFallbackC = !cleanValuePick.isValueBet;
    const kellyValue = computeFractionalKelly(
      cleanValuePick.estimatedProb,
      cleanValuePick.odds,
      riskConfig.kellyMultiplier * 0.7,
      riskConfig.dailyCapPct * 0.22
    );

    const targetStakeC =
      kellyValue > 0
        ? Math.min(ticketCBudgetMax, balance * kellyValue)
        : Math.min(ticketCBudgetMax, balance * riskConfig.baseUnitPct * 0.55);

    const stakeC = Math.max(1, roundMoney(targetStakeC));
    const potentialReturnC = roundMoney(stakeC * cleanValuePick.odds);
    const netProfitC = roundMoney(potentialReturnC - stakeC);

    usedMatchIdsAcrossTickets.add(cleanValuePick.matchId);
    usedSelectionIdsAcrossTickets.add(cleanValuePick.selectionId);
    matchStakeExposure.set(
      cleanValuePick.matchId,
      roundMoney((matchStakeExposure.get(cleanValuePick.matchId) ?? 0) + stakeC)
    );

    tickets.push({
      id: "ticket-c-value-high-return",
      code: "C",
      type: "value_high_return",
      title: "Ticket C — Especiales / Valor",
      subtitle: cleanValuePick.isSpecialEstimate
        ? `Proyección estadística · Entrar en Betano si paga ≥ ${cleanValuePick.minProfitableOdds.toFixed(2)}`
        : "Valor matemático en partido independiente (BTTS, +2.5, Córners, Tarjetas o Remates)",
      selections: [cleanValuePick],
      combinedOdds: cleanValuePick.odds,
      stake: stakeC,
      potentialReturn: potentialReturnC,
      netProfit: netProfitC,
      confidencePct: cleanValuePick.confidenceScore,
      expectedValuePct: Math.round(cleanValuePick.expectedValue * 1000) / 10,
      kellyFractionUsed:
        balance > 0 ? Math.round((stakeC / balance) * 1000) / 10 : 0,
      fallbackMode: isFallbackC,
      tagLabel: cleanValuePick.isSpecialEstimate
        ? "Especial · Verificar en Betano"
        : isFallbackC
          ? "Alta Probabilidad"
          : "Value EV+",
      rationale: cleanValuePick.isSpecialEstimate
        ? "Proyección Poisson en un partido distinto a los Tickets A y B. Ingresa la cuota real de Betano arriba para recalcular tu ganancia exacta."
        : "Stake controlado en un encuentro 100% independiente enfocado en mercados de goles y estadísticas con mejor margen de valor.",
    });
  }

  // Final daily cap guard
  const totalRawStake = tickets.reduce((sum, t) => sum + t.stake, 0);
  if (totalRawStake > effectiveBudget && effectiveBudget > 0) {
    const factor = effectiveBudget / totalRawStake;
    tickets.forEach((ticket) => {
      if (ticket.singleAllocations) {
        ticket.singleAllocations = ticket.singleAllocations.map((alloc) => {
          const stake = Math.max(1, roundMoney(alloc.stake * factor));
          const potentialReturn = roundMoney(stake * alloc.selection.odds);
          return {
            ...alloc,
            stake,
            potentialReturn,
            netProfit: roundMoney(potentialReturn - stake),
          };
        });
        ticket.stake = roundMoney(
          ticket.singleAllocations.reduce((s, a) => s + a.stake, 0)
        );
        ticket.potentialReturn = roundMoney(
          ticket.singleAllocations.reduce((s, a) => s + a.potentialReturn, 0)
        );
        ticket.netProfit = roundMoney(ticket.potentialReturn - ticket.stake);
      } else {
        ticket.stake = Math.max(1, roundMoney(ticket.stake * factor));
        ticket.potentialReturn = roundMoney(ticket.stake * ticket.combinedOdds);
        ticket.netProfit = roundMoney(ticket.potentialReturn - ticket.stake);
      }
      ticket.kellyFractionUsed =
        balance > 0 ? Math.round((ticket.stake / balance) * 1000) / 10 : 0;
    });
  }

  // Final strict audit of cross-ticket match counts and 4% exposure cap
  const matchTicketCount = new Map<string, number>();
  const finalMatchExposure = new Map<string, number>();

  tickets.forEach((ticket) => {
    const seenInTicket = new Set<string>();
    if (ticket.singleAllocations) {
      ticket.singleAllocations.forEach((alloc) => {
        const mId = alloc.selection.matchId;
        if (!seenInTicket.has(mId)) {
          seenInTicket.add(mId);
          matchTicketCount.set(mId, (matchTicketCount.get(mId) ?? 0) + 1);
        }
        finalMatchExposure.set(
          mId,
          roundMoney((finalMatchExposure.get(mId) ?? 0) + alloc.stake)
        );
      });
    } else {
      ticket.selections.forEach((sel) => {
        const mId = sel.matchId;
        if (!seenInTicket.has(mId)) {
          seenInTicket.add(mId);
          matchTicketCount.set(mId, (matchTicketCount.get(mId) ?? 0) + 1);
        }
        finalMatchExposure.set(
          mId,
          roundMoney((finalMatchExposure.get(mId) ?? 0) + ticket.stake)
        );
      });
    }
  });

  // Safety trim on Ticket B if rounding pushed repeated match above exact 4% bankroll
  if (repeatedBankerMatchId) {
    const combinedExp = finalMatchExposure.get(repeatedBankerMatchId) ?? 0;
    if (combinedExp > maxRepeatedMatchExposure) {
      const ticketB = tickets.find((t) => t.code === "B");
      if (ticketB) {
        const excess = roundMoney(combinedExp - maxRepeatedMatchExposure);
        const adjustedStake = roundMoney(Math.max(0.5, ticketB.stake - excess));
        ticketB.stake = adjustedStake;
        ticketB.potentialReturn = roundMoney(adjustedStake * ticketB.combinedOdds);
        ticketB.netProfit = roundMoney(ticketB.potentialReturn - adjustedStake);
        ticketB.kellyFractionUsed =
          balance > 0 ? Math.round((adjustedStake / balance) * 1000) / 10 : 0;
        finalMatchExposure.set(
          repeatedBankerMatchId,
          roundMoney(combinedExp - excess)
        );
      }
    }
  }

  const repeatedMatchIds = Array.from(matchTicketCount.entries())
    .filter(([, count]) => count > 1)
    .map(([mId]) => mId);

  const repeatedMatchExposurePct =
    repeatedMatchIds.length > 0 && balance > 0
      ? Math.round(
          ((finalMatchExposure.get(repeatedMatchIds[0]) ?? 0) / balance) * 1000
        ) / 10
      : null;

  const totalAllocatedStake = roundMoney(tickets.reduce((sum, t) => sum + t.stake, 0));

  return {
    tickets,
    totalAllocatedStake,
    budget,
    usedHighProbFallback: !hasStrictValueBets,
    eligibleMatchCount: eligibleMatches.length,
    betanoMatchCount: betanoMatches.length,
    referenceMatchCount: referenceMatches.length,
    strictNoRepeat,
    repeatedMatchIds,
    repeatedMatchCount: repeatedMatchIds.length,
    repeatedBankerSelectionId:
      repeatedMatchIds.length > 0 ? repeatedBankerSelectionId : null,
    repeatedMatchExposurePct,
  };
}

export interface ParlayCalculation {
  combinedOdds: number;
  combinedEstimatedProb: number;
  impliedProb: number;
  expectedValuePct: number;
  stake: number;
  potentialReturn: number;
  netProfit: number;
  hasSameMatchConflict: boolean;
}

export function calculateParlayMetrics(
  selections: EvaluatedSelection[],
  stake: number
): ParlayCalculation {
  if (selections.length === 0) {
    return {
      combinedOdds: 0,
      combinedEstimatedProb: 0,
      impliedProb: 0,
      expectedValuePct: 0,
      stake: Math.max(0, stake),
      potentialReturn: 0,
      netProfit: 0,
      hasSameMatchConflict: false,
    };
  }

  const uniqueMatches = new Set(selections.map((s) => s.matchId));
  const hasSameMatchConflict = uniqueMatches.size < selections.length;

  const combinedOdds =
    Math.round(selections.reduce((acc, s) => acc * s.odds, 1) * 100) / 100;
  const combinedEstimatedProb = selections.reduce((acc, s) => acc * s.estimatedProb, 1);
  const impliedProb = combinedOdds > 0 ? 1 / combinedOdds : 0;
  const expectedValuePct =
    Math.round((combinedEstimatedProb * combinedOdds - 1) * 1000) / 10;

  const safeStake = Math.max(0, roundMoney(stake));
  const potentialReturn = roundMoney(safeStake * combinedOdds);
  const netProfit = roundMoney(potentialReturn - safeStake);

  return {
    combinedOdds,
    combinedEstimatedProb,
    impliedProb,
    expectedValuePct,
    stake: safeStake,
    potentialReturn,
    netProfit,
    hasSameMatchConflict,
  };
}

export interface SingleBetRecommendation {
  recommendedStake: number;
  fallbackActionStake: number;
  potentialReturn: number;
  netProfit: number;
  kellyPct: number;
  verdict: EvaluatedSelection["valueVerdict"];
  verdictLabel: "Value Bet" | "Justa" | "Sin valor";
}

/**
 * Computes real-time Fractional Kelly stake, EV verdict, and net potential profit
 * for ANY single selection whenever the user views or edits the Betano odd.
 */
export function computeSingleBetRecommendation(
  selection: EvaluatedSelection,
  balance: number,
  riskProfile: RiskProfile,
  remainingDailyCap?: number
): SingleBetRecommendation {
  const safeBalance = Math.max(0, balance);
  const cfg = RISK_CONFIGS[riskProfile];
  const cap =
    typeof remainingDailyCap === "number" && remainingDailyCap > 0
      ? remainingDailyCap
      : roundMoney(safeBalance * cfg.dailyCapPct);
  const maxSingle = Math.min(cap, roundMoney(safeBalance * cfg.maxSingleStakePct));
  const baseUnit = roundMoney(safeBalance * cfg.baseUnitPct);

  const kellyFraction = computeFractionalKelly(
    selection.estimatedProb,
    selection.odds,
    cfg.kellyMultiplier,
    cfg.maxSingleStakePct
  );

  const verdict = selection.valueVerdict;
  const verdictLabel =
    verdict === "value_bet"
      ? "Value Bet"
      : verdict === "fair"
        ? "Justa"
        : "Sin valor";

  let recommendedStake = 0;
  if (safeBalance > 0) {
    if (verdict === "value_bet") {
      const kellyAmt = roundMoney(safeBalance * kellyFraction);
      recommendedStake = Math.max(1, Math.min(maxSingle || baseUnit, kellyAmt || baseUnit));
    } else if (verdict === "fair") {
      recommendedStake = Math.max(
        1,
        Math.min(maxSingle || baseUnit, roundMoney(baseUnit * 0.6))
      );
    } else {
      // Negative EV: Kelly recommends 0 stake (do not bet)
      recommendedStake = 0;
    }
  }

  const fallbackActionStake =
    recommendedStake > 0
      ? recommendedStake
      : safeBalance > 0
        ? Math.max(1, roundMoney(baseUnit * 0.5))
        : 0;

  const displayStake = recommendedStake > 0 ? recommendedStake : fallbackActionStake;
  const potentialReturn = roundMoney(displayStake * selection.odds);
  const netProfit = roundMoney(potentialReturn - displayStake);

  return {
    recommendedStake,
    fallbackActionStake,
    potentialReturn,
    netProfit,
    kellyPct: safeBalance > 0 ? Math.round((recommendedStake / safeBalance) * 1000) / 10 : 0,
    verdict,
    verdictLabel,
  };
}
