import type {
  EvaluatedSelection,
  GeneratedTicket,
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

/**
 * Computes Fractional Kelly fraction: f = multiplier * max(0, (b*p - q) / b),
 * where b = odds - 1 and q = 1 - p.
 */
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
 * Picks top selections ensuring at most one selection per match to avoid correlated legs.
 */
function pickUniqueMatchSelections(
  candidates: EvaluatedSelection[],
  count: number,
  excludedSelectionIds: Set<string> = new Set()
): EvaluatedSelection[] {
  const picked: EvaluatedSelection[] = [];
  const usedMatches = new Set<string>();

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
  /** When true (default), includes both direct Betano odds and Market Reference consensus odds */
  includeReferenceOdds?: boolean;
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
 * Generates ready-to-play tickets (A: Safe Singles, B: Balanced Parlay, C: Value/High Return)
 * using Fractional Kelly sizing while respecting the daily bankroll cap.
 * Guarantees ticket generation whenever >= 1 match has odds available, with a smart
 * "Alta Probabilidad" fallback when no markets cross a strict EV+ threshold.
 */
export function generateDailyTickets(
  analyzedMatches: MatchWithAnalysis[],
  balance: number,
  riskProfile: RiskProfile,
  stakedToday = 0,
  options: TicketGenerationOptions = {}
): TicketGenerationResult {
  const includeReferenceOdds = options.includeReferenceOdds ?? true;
  const budget = computeBankrollMetrics(balance, riskProfile, stakedToday);
  const { riskConfig, remainingDailyCap } = budget;

  const betanoMatches = analyzedMatches.filter((m) => m.oddsSource === "betano" && m.hasOdds);
  const referenceMatches = analyzedMatches.filter(
    (m) => m.oddsSource === "reference" && m.hasOdds
  );

  const eligibleMatches = includeReferenceOdds
    ? [...betanoMatches, ...referenceMatches]
    : betanoMatches;

  const availableSelections = eligibleMatches.flatMap((m) => m.selections);

  if (availableSelections.length === 0 || balance <= 0) {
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

  // Prefer Betano direct slightly over reference when scores are tied
  const sourceBonus = (s: EvaluatedSelection) => (s.oddsSource === "betano" ? 0.015 : 0);

  const hasStrictValueBets = availableSelections.some((s) => s.isValueBet);
  const effectiveBudget = remainingDailyCap > 0 ? remainingDailyCap : budget.dailyCap;

  const ticketABudgetMax = effectiveBudget * 0.52;
  const ticketBBudgetMax = effectiveBudget * 0.28;
  const ticketCBudgetMax = effectiveBudget * 0.2;

  const tickets: GeneratedTicket[] = [];

  // ---------------------------------------------------------------------------
  // TICKET A — Seguras (Simples): 1 to 3 highest-probability single bets
  // ---------------------------------------------------------------------------
  const safePool = [...availableSelections]
    .filter((s) => s.odds >= 1.15 && s.odds <= 2.3)
    .sort((a, b) => {
      const scoreA =
        a.estimatedProb * 1.2 + Math.max(-0.06, a.expectedValue) * 0.85 + sourceBonus(a);
      const scoreB =
        b.estimatedProb * 1.2 + Math.max(-0.06, b.expectedValue) * 0.85 + sourceBonus(b);
      return scoreB - scoreA;
    });

  const safePicks =
    safePool.length > 0
      ? pickUniqueMatchSelections(safePool, Math.min(3, eligibleMatches.length))
      : pickUniqueMatchSelections(
          [...availableSelections].sort((a, b) => b.estimatedProb - a.estimatedProb),
          Math.min(3, eligibleMatches.length)
        );

  if (safePicks.length > 0) {
    const isFallbackA = !safePicks.some((p) => p.isValueBet);

    const rawAllocations = safePicks.map((sel) => {
      const kellyF = computeFractionalKelly(
        sel.estimatedProb,
        sel.odds,
        riskConfig.kellyMultiplier,
        riskConfig.maxSingleStakePct
      );
      const appliedFraction = kellyF > 0 ? kellyF : riskConfig.baseUnitPct * 0.7;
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
      title: "Ticket A — Seguras (Simples)",
      subtitle: `${safePicks.length} ${safePicks.length === 1 ? "apuesta individual" : "apuestas individuales"} de mayor probabilidad`,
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
      rationale: isFallbackA
        ? "Selecciones de mayor probabilidad real y menor margen de casa (no-vig) para operar con disciplina cuando el mercado está muy eficiente."
        : "Diseñado para proteger el bankroll: apuestas simples independientes que evitan el riesgo de perder todo por un solo partido.",
    });
  }

  // ---------------------------------------------------------------------------
  // TICKET B — Combinada Balanceada: 1 parlay of 2-3 uncorrelated selections
  // ---------------------------------------------------------------------------
  if (eligibleMatches.length >= 2) {
    const parlayPool = [...availableSelections]
      .filter((s) => s.odds >= 1.25 && s.odds <= 2.35)
      .sort((a, b) => {
        const scoreA =
          a.estimatedProb * 0.95 + Math.max(-0.07, a.expectedValue) * 1.0 + sourceBonus(a);
        const scoreB =
          b.estimatedProb * 0.95 + Math.max(-0.07, b.expectedValue) * 1.0 + sourceBonus(b);
        return scoreB - scoreA;
      });

    const parlayPicks = pickUniqueMatchSelections(
      parlayPool.length >= 2
        ? parlayPool
        : [...availableSelections].sort((a, b) => b.estimatedProb - a.estimatedProb),
      Math.min(3, eligibleMatches.length)
    );

    const trimmedParlayPicks =
      parlayPicks.length === 3 &&
      parlayPicks.reduce((acc, s) => acc * s.odds, 1) > 5.5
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
        title: "Ticket B — Combinada Balanceada",
        subtitle: `Parlay de ${trimmedParlayPicks.length} selecciones con riesgo controlado`,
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
        rationale: isFallbackB
          ? "Combinada armada con los favoritos más sólidos y menor overround del mercado actual en partidos sin correlación."
          : "Combina selecciones sin correlación entre distintos partidos para multiplicar la cuota manteniendo probabilidad conjunta saludable.",
      });
    }
  }

  // ---------------------------------------------------------------------------
  // TICKET C — Valor / Retorno Alto: 1 EV+ pick or best attractive-odds fallback
  // ---------------------------------------------------------------------------
  const usedInSafe = new Set(safePicks.map((s) => s.selectionId));
  const strictValueHigh = [...availableSelections]
    .filter((s) => s.isValueBet && s.odds >= 1.85)
    .sort((a, b) => b.expectedValue - a.expectedValue);

  const attractiveFallback = [...availableSelections]
    .filter((s) => s.odds >= 1.65 && s.odds <= 3.4)
    .sort((a, b) => {
      // Maximize probability + lowest house margin (closest EV to 0+)
      const scoreA = a.estimatedProb * 0.65 + a.expectedValue * 1.4 + sourceBonus(a);
      const scoreB = b.estimatedProb * 0.65 + b.expectedValue * 1.4 + sourceBonus(b);
      return scoreB - scoreA;
    });

  const anyRemaining = [...availableSelections].sort(
    (a, b) => b.expectedValue - a.expectedValue || b.estimatedProb - a.estimatedProb
  );

  const valuePick =
    strictValueHigh.find((s) => !usedInSafe.has(s.selectionId)) ??
    strictValueHigh[0] ??
    attractiveFallback.find((s) => !usedInSafe.has(s.selectionId)) ??
    attractiveFallback[0] ??
    anyRemaining.find((s) => !usedInSafe.has(s.selectionId)) ??
    anyRemaining[0];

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
        : Math.min(ticketCBudgetMax, balance * riskConfig.baseUnitPct * 0.5);

    const stakeC = Math.max(1, roundMoney(targetStakeC));
    const potentialReturnC = roundMoney(stakeC * valuePick.odds);
    const netProfitC = roundMoney(potentialReturnC - stakeC);

    tickets.push({
      id: "ticket-c-value-high-return",
      code: "C",
      type: "value_high_return",
      title: isFallbackC
        ? "Ticket C — Retorno Controlado"
        : "Ticket C — Valor / Retorno Alto",
      subtitle: isFallbackC
        ? "Mejor relación cuota / probabilidad real disponible hoy"
        : "Selección EV+ con mayor margen matemático",
      selections: [valuePick],
      combinedOdds: valuePick.odds,
      stake: stakeC,
      potentialReturn: potentialReturnC,
      netProfit: netProfitC,
      confidencePct: valuePick.confidenceScore,
      expectedValuePct: Math.round(valuePick.expectedValue * 1000) / 10,
      kellyFractionUsed: balance > 0 ? Math.round((stakeC / balance) * 1000) / 10 : 0,
      fallbackMode: isFallbackC,
      tagLabel: isFallbackC ? "Alta Probabilidad" : "Value EV+",
      rationale: isFallbackC
        ? "Sin desfase EV+ estricto en este corte: se selecciona la cuota de mayor eficiencia (menor margen de casa) con stake reducido."
        : "Stake reducido por Criterio de Kelly fraccionado: captura asimetría donde nuestra probabilidad real supera claramente a la cuota del mercado.",
    });
  }

  // Final daily cap guard across all generated tickets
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
