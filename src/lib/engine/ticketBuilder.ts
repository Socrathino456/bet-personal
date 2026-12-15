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

export interface TicketGenerationOptions {
  includeReferenceOdds?: boolean;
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
}

/**
 * Generates 3 diverse tickets prioritizing 1. Football -> 2. NBA (never letting "Other" displace them):
 * - Strictly excludes any match already started, starting within <= 5 minutes, or with a non-scheduled status.
 * - Ticket A: Seguras / Base (Double Chance, Over 1.5 goals, NBA Totals, solid anchors)
 * - Ticket B: Combinada Variada (2-3 uncorrelated legs mixing distinct market types)
 * - Ticket C: Especiales / Valor (EV+ or best projection in BTTS, Over 2.5, Corners, Cards, Shots on Target)
 */
export function generateDailyTickets(
  analyzedMatches: MatchWithAnalysis[],
  balance: number,
  riskProfile: RiskProfile,
  stakedToday = 0,
  options: TicketGenerationOptions = {}
): TicketGenerationResult {
  const includeReferenceOdds = options.includeReferenceOdds ?? true;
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
    };
  }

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
      // Bonus for high-safety non-1X2 markets (Double Chance, Over 1.5 / Under 3.5, NBA Totals)
      const safeMarketBonus = (s: EvaluatedSelection) => {
        if (s.marketType === "double_chance") return 0.06;
        if (s.marketType === "totals" && (s.point === 1.5 || s.point === 3.5 || s.sport === "basketball")) {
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

  const targetSafeCount = Math.min(3, eligibleMatches.length);
  const safeCandidates = safePool.length > 0 ? safePool : [...basePool].sort((a, b) => b.estimatedProb - a.estimatedProb);

  // Build Ticket A mixing Football (Double Chance / Totals / Favorite) + 1 NBA pick if available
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

  // Fill any remaining slots
  for (const c of safeCandidates) {
    if (safePicks.length >= targetSafeCount) break;
    if (usedSafeMatches.has(c.matchId)) continue;
    safePicks.push(c);
    usedSafeMatches.add(c.matchId);
  }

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
    const scaleA = rawTotalA > ticketABudgetMax && rawTotalA > 0 ? ticketABudgetMax / rawTotalA : 1;

    const singleAllocations: TicketSingleAllocation[] = rawAllocations.map(
      ({ sel, appliedFraction, rawStake }) => {
        const stake = Math.max(1, roundMoney(rawStake * scaleA));
        const potentialReturn = roundMoney(stake * sel.odds);
        const netProfit = roundMoney(potentialReturn - stake);
        return {
          selection: sel,
          stake,
          potentialReturn,
          netProfit,
          kellyFraction: appliedFraction * scaleA,
        };
      }
    );

    const totalStakeA = roundMoney(singleAllocations.reduce((s, a) => s + a.stake, 0));
    const totalReturnA = roundMoney(singleAllocations.reduce((s, a) => s + a.potentialReturn, 0));
    const totalNetProfitA = roundMoney(totalReturnA - totalStakeA);
    const weightedAvgOddsA =
      totalStakeA > 0 ? Math.round((totalReturnA / totalStakeA) * 100) / 100 : safePicks[0].odds;
    const avgConfidenceA = Math.round(
      safePicks.reduce((s, p) => s + p.confidenceScore, 0) / safePicks.length
    );
    const avgEvA =
      Math.round(
        (safePicks.reduce((s, p) => s + p.expectedValue, 0) / safePicks.length) * 1000
      ) / 10;

    tickets.push({
      id: "ticket-a-safe-singles",
      code: "A",
      type: "safe_singles",
      title: "Ticket A — Seguras / Base",
      subtitle: `${safePicks.length} simples (Doble Op., Goles, Totales NBA y favoritos)`,
      selections: safePicks,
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
        "Prioriza Fútbol y NBA usando mercados de alta probabilidad (Doble Oportunidad, goles o totales) para cuidar el bankroll sin depender solo de 1X2.",
    });
  }

  // ---------------------------------------------------------------------------
  // TICKET B — Combinada Variada (2 a 3 selecciones mezclando distintos mercados)
  // ---------------------------------------------------------------------------
  if (eligibleMatches.length >= 2) {
    const parlayCandidates = [...basePool]
      .filter((s) => s.odds >= 1.24 && s.odds <= 2.35 && s.estimatedProb >= 0.48)
      .sort((a, b) => {
        const scoreA =
          a.estimatedProb * 0.92 + Math.max(-0.07, a.expectedValue) * 1.0 + priorityScoreBonus(a);
        const scoreB =
          b.estimatedProb * 0.92 + Math.max(-0.07, b.expectedValue) * 1.0 + priorityScoreBonus(b);
        return scoreB - scoreA;
      });

    const effectiveParlayPool =
      parlayCandidates.length >= 2
        ? parlayCandidates
        : [...basePool].sort((a, b) => b.estimatedProb - a.estimatedProb);

    const parlayPicks: EvaluatedSelection[] = [];
    const usedParlayMatches = new Set<string>();
    const usedParlayMarkets = new Set<MarketType>();

    // Leg 1: Football Goals or BTTS
    const goalsOrBttsLeg = effectiveParlayPool.find(
      (s) =>
        s.sport === "football" &&
        (s.marketType === "totals" || s.marketType === "btts") &&
        !usedParlayMatches.has(s.matchId)
    );
    if (goalsOrBttsLeg) {
      parlayPicks.push(goalsOrBttsLeg);
      usedParlayMatches.add(goalsOrBttsLeg.matchId);
      usedParlayMarkets.add(goalsOrBttsLeg.marketType);
    }

    // Leg 2: Football Double Chance or H2H (different match & different market type)
    const resultOrDcLeg = effectiveParlayPool.find(
      (s) =>
        s.sport === "football" &&
        (s.marketType === "double_chance" || s.marketType === "h2h") &&
        !usedParlayMatches.has(s.matchId) &&
        !usedParlayMarkets.has(s.marketType)
    );
    if (resultOrDcLeg) {
      parlayPicks.push(resultOrDcLeg);
      usedParlayMatches.add(resultOrDcLeg.matchId);
      usedParlayMarkets.add(resultOrDcLeg.marketType);
    }

    // Leg 3: Corners/Cards with real odds OR NBA (Spread / Totals / ML)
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

    if (thirdDiverseLeg && parlayPicks.length < 3) {
      parlayPicks.push(thirdDiverseLeg);
      usedParlayMatches.add(thirdDiverseLeg.matchId);
      usedParlayMarkets.add(thirdDiverseLeg.marketType);
    }

    // Fill up to 2 legs minimum if needed
    for (const c of effectiveParlayPool) {
      if (parlayPicks.length >= Math.min(3, eligibleMatches.length)) break;
      if (usedParlayMatches.has(c.matchId)) continue;
      parlayPicks.push(c);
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
      const combinedProbB = trimmedParlayPicks.reduce((acc, s) => acc * s.estimatedProb, 1);
      const parlayEvB = combinedProbB * combinedOddsB - 1;
      const isFallbackB = parlayEvB < 0.01;

      const kellyParlay = computeFractionalKelly(
        combinedProbB,
        combinedOddsB,
        riskConfig.kellyMultiplier * 0.75,
        riskConfig.dailyCapPct * 0.3
      );

      const targetStakeB =
        kellyParlay > 0
          ? Math.min(ticketBBudgetMax, balance * kellyParlay)
          : Math.min(ticketBBudgetMax, balance * riskConfig.baseUnitPct * 0.65);

      const stakeB = Math.max(1, roundMoney(targetStakeB));
      const potentialReturnB = roundMoney(stakeB * combinedOddsB);
      const netProfitB = roundMoney(potentialReturnB - stakeB);
      const confidenceB = Math.round(
        Math.min(86, Math.max(34, combinedProbB * 115 + Math.max(0, parlayEvB) * 35))
      );

      tickets.push({
        id: "ticket-b-balanced-parlay",
        code: "B",
        type: "balanced_parlay",
        title: "Ticket B — Combinada Variada",
        subtitle: `Parlay de ${trimmedParlayPicks.length} mercados distintos sin correlación`,
        selections: trimmedParlayPicks,
        combinedOdds: combinedOddsB,
        stake: stakeB,
        potentialReturn: potentialReturnB,
        netProfit: netProfitB,
        confidencePct: confidenceB,
        expectedValuePct: Math.round(parlayEvB * 1000) / 10,
        kellyFractionUsed: balance > 0 ? Math.round((stakeB / balance) * 1000) / 10 : 0,
        fallbackMode: isFallbackB,
        tagLabel: isFallbackB ? "Alta Probabilidad" : "Value EV+",
        rationale:
          "Combina distintos tipos de mercado (Goles/BTTS + Doble Oportunidad/Resultado + NBA o Especiales) en partidos independientes para diversificar riesgo.",
      });
    }
  }

  // ---------------------------------------------------------------------------
  // TICKET C — Especiales / Valor (EV+): BTTS, Over 2.5, Córners, Tarjetas o Remates al arco
  // ---------------------------------------------------------------------------
  const usedInSafe = new Set(safePicks.map((s) => s.selectionId));
  const isSpecialValueMarket = (s: EvaluatedSelection) =>
    s.marketType === "btts" ||
    s.marketType === "corners" ||
    s.marketType === "cards" ||
    s.marketType === "shots_on_target" ||
    (s.marketType === "totals" && s.sport === "football" && s.side === "over" && (s.point ?? 0) >= 2.5);

  // 1. Live-odds EV+ in special/goals markets
  const liveSpecialEv = [...liveOddsSelections]
    .filter((s) => isSpecialValueMarket(s) && s.isValueBet)
    .sort((a, b) => b.expectedValue - a.expectedValue);

  // 2. Live-odds strong candidate in special/goals markets (BTTS, Over 2.5, Corners, Cards)
  const liveSpecialStrong = [...liveOddsSelections]
    .filter((s) => isSpecialValueMarket(s) && s.odds >= 1.55)
    .sort(
      (a, b) =>
        b.estimatedProb * 0.7 +
        b.expectedValue * 1.3 +
        priorityScoreBonus(b) -
        (a.estimatedProb * 0.7 + a.expectedValue * 1.3 + priorityScoreBonus(a))
    );

  // 3. Statistical Special Estimate (Corners +8.5, Cards +3.5/+4.5, Shots on Target +7.5/+8.5, BTTS)
  const projectedSpecialStrong = [...allSelections]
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

  // 4. General EV+ or best remaining pick
  const generalFallback = [...basePool]
    .filter((s) => s.odds >= 1.65)
    .sort((a, b) => b.expectedValue - a.expectedValue || b.estimatedProb - a.estimatedProb);

  const valuePick =
    liveSpecialEv.find((s) => !usedInSafe.has(s.selectionId)) ??
    liveSpecialEv[0] ??
    liveSpecialStrong.find((s) => !usedInSafe.has(s.selectionId)) ??
    liveSpecialStrong[0] ??
    projectedSpecialStrong[0] ??
    generalFallback.find((s) => !usedInSafe.has(s.selectionId)) ??
    generalFallback[0] ??
    basePool[0];

  if (valuePick) {
    const isFallbackC = !valuePick.isValueBet;
    const kellyValue = computeFractionalKelly(
      valuePick.estimatedProb,
      valuePick.odds,
      riskConfig.kellyMultiplier * 0.7,
      riskConfig.dailyCapPct * 0.22
    );

    const targetStakeC =
      kellyValue > 0
        ? Math.min(ticketCBudgetMax, balance * kellyValue)
        : Math.min(ticketCBudgetMax, balance * riskConfig.baseUnitPct * 0.55);

    const stakeC = Math.max(1, roundMoney(targetStakeC));
    const potentialReturnC = roundMoney(stakeC * valuePick.odds);
    const netProfitC = roundMoney(potentialReturnC - stakeC);

    tickets.push({
      id: "ticket-c-value-high-return",
      code: "C",
      type: "value_high_return",
      title: "Ticket C — Especiales / Valor",
      subtitle: valuePick.isSpecialEstimate
        ? `Proyección estadística · Entrar en Betano si paga ≥ ${valuePick.minProfitableOdds.toFixed(2)}`
        : "Valor matemático en BTTS, Goles +2.5, Córners, Tarjetas o Remates",
      selections: [valuePick],
      combinedOdds: valuePick.odds,
      stake: stakeC,
      potentialReturn: potentialReturnC,
      netProfit: netProfitC,
      confidencePct: valuePick.confidenceScore,
      expectedValuePct: Math.round(valuePick.expectedValue * 1000) / 10,
      kellyFractionUsed: balance > 0 ? Math.round((stakeC / balance) * 1000) / 10 : 0,
      fallbackMode: isFallbackC,
      tagLabel: valuePick.isSpecialEstimate
        ? "Especial · Verificar en Betano"
        : isFallbackC
          ? "Alta Probabilidad"
          : "Value EV+",
      rationale: valuePick.isSpecialEstimate
        ? "Proyección Poisson en mercado estadístico especial. Ingresa la cuota real que ves en Betano arriba para recalcular tu ganancia exacta."
        : "Stake controlado enfocado en mercados de goles y estadísticas donde Betano suele dejar mayor margen de valor que en 1X2.",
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

  const totalAllocatedStake = roundMoney(tickets.reduce((sum, t) => sum + t.stake, 0));

  return {
    tickets,
    totalAllocatedStake,
    budget,
    usedHighProbFallback: !hasStrictValueBets,
    eligibleMatchCount: eligibleMatches.length,
    betanoMatchCount: betanoMatches.length,
    referenceMatchCount: referenceMatches.length,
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
