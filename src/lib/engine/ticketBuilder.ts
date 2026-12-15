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

export interface TicketGenerationResult {
  tickets: GeneratedTicket[];
  totalAllocatedStake: number;
  budget: BankrollBudgetMetrics;
}

/**
 * Generates 3 ready-to-play tickets (A: Safe Singles, B: Balanced Parlay, C: Value/High Return)
 * using Fractional Kelly sizing while strictly respecting the daily bankroll cap.
 */
export function generateDailyTickets(
  analyzedMatches: MatchWithAnalysis[],
  balance: number,
  riskProfile: RiskProfile,
  stakedToday = 0
): TicketGenerationResult {
  const budget = computeBankrollMetrics(balance, riskProfile, stakedToday);
  const { riskConfig, remainingDailyCap } = budget;

  const availableSelections = analyzedMatches
    .filter((m) => m.availableOnBetano)
    .flatMap((m) => m.selections);

  if (availableSelections.length === 0 || balance <= 0) {
    return {
      tickets: [],
      totalAllocatedStake: 0,
      budget,
    };
  }

  // Work with active daily budget (if user already hit cap today, preview using dailyCap scaled down or remaining)
  const effectiveBudget = remainingDailyCap > 0 ? remainingDailyCap : budget.dailyCap;

  // Target budget shares across Ticket A (50%), Ticket B (30%), Ticket C (20%)
  const ticketABudgetMax = effectiveBudget * 0.52;
  const ticketBBudgetMax = effectiveBudget * 0.28;
  const ticketCBudgetMax = effectiveBudget * 0.2;

  const tickets: GeneratedTicket[] = [];

  // ---------------------------------------------------------------------------
  // TICKET A — Seguras (Simples): 2 to 3 high-probability single bets
  // ---------------------------------------------------------------------------
  const safeCandidates = [...availableSelections]
    .filter((s) => s.odds >= 1.28 && s.odds <= 2.15 && s.estimatedProb >= 0.56)
    .sort((a, b) => {
      const scoreA = a.estimatedProb * 1.15 + Math.max(0, a.expectedValue) * 0.9;
      const scoreB = b.estimatedProb * 1.15 + Math.max(0, b.expectedValue) * 0.9;
      return scoreB - scoreA;
    });

  const safePicks =
    safeCandidates.length >= 2
      ? pickUniqueMatchSelections(safeCandidates, 3)
      : pickUniqueMatchSelections(
          [...availableSelections].sort((a, b) => b.estimatedProb - a.estimatedProb),
          Math.min(3, availableSelections.length)
        );

  if (safePicks.length > 0) {
    const rawAllocations = safePicks.map((sel) => {
      const kellyF = computeFractionalKelly(
        sel.estimatedProb,
        sel.odds,
        riskConfig.kellyMultiplier,
        riskConfig.maxSingleStakePct
      );
      // Fallback to 65% of base unit for high-confidence anchors with tight vig
      const appliedFraction = kellyF > 0 ? kellyF : riskConfig.baseUnitPct * 0.65;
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
      subtitle: `${safePicks.length} apuestas individuales de alta probabilidad`,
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
      rationale:
        "Diseñado para proteger el bankroll: apuestas simples independientes que evitan el riesgo de perder todo por un solo partido.",
    });
  }

  // ---------------------------------------------------------------------------
  // TICKET B — Combinada Balanceada: 1 parlay of 2-3 controlled-risk selections
  // ---------------------------------------------------------------------------
  const parlayCandidates = [...availableSelections]
    .filter((s) => s.odds >= 1.38 && s.odds <= 2.25 && s.estimatedProb >= 0.52)
    .sort((a, b) => {
      const scoreA = a.estimatedProb * 0.8 + a.expectedValue * 1.1;
      const scoreB = b.estimatedProb * 0.8 + b.expectedValue * 1.1;
      return scoreB - scoreA;
    });

  // Prefer picks that diversify across leagues/matches; target 2-3 legs with combined odds ~2.5-4.8
  const parlayPicks = pickUniqueMatchSelections(
    parlayCandidates.length >= 2 ? parlayCandidates : availableSelections,
    3
  );

  // If 3 legs make combined odds too aggressive (>5.2), trim to top 2 legs
  const trimmedParlayPicks =
    parlayPicks.length === 3 &&
    parlayPicks.reduce((acc, s) => acc * s.odds, 1) > 5.2
      ? parlayPicks.slice(0, 2)
      : parlayPicks;

  if (trimmedParlayPicks.length >= 2) {
    const combinedOddsB =
      Math.round(trimmedParlayPicks.reduce((acc, s) => acc * s.odds, 1) * 100) / 100;
    const combinedProbB = trimmedParlayPicks.reduce((acc, s) => acc * s.estimatedProb, 1);
    const parlayEvB = combinedProbB * combinedOddsB - 1;

    const kellyParlay = computeFractionalKelly(
      combinedProbB,
      combinedOddsB,
      riskConfig.kellyMultiplier * 0.75,
      riskConfig.dailyCapPct * 0.3
    );

    const targetStakeB =
      kellyParlay > 0
        ? Math.min(ticketBBudgetMax, balance * kellyParlay)
        : Math.min(ticketBBudgetMax, balance * riskConfig.baseUnitPct * 0.75);

    const stakeB = Math.max(1, roundMoney(targetStakeB));
    const potentialReturnB = roundMoney(stakeB * combinedOddsB);
    const netProfitB = roundMoney(potentialReturnB - stakeB);
    const confidenceB = Math.round(
      Math.min(84, Math.max(32, combinedProbB * 115 + Math.max(0, parlayEvB) * 35))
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
      rationale:
        "Combina selecciones sin correlación entre distintos partidos para multiplicar la cuota manteniendo probabilidad conjunta saludable.",
    });
  }

  // ---------------------------------------------------------------------------
  // TICKET C — Valor / Retorno Alto: 1 lower-stake EV+ value selection
  // ---------------------------------------------------------------------------
  const usedInSafe = new Set(safePicks.map((s) => s.selectionId));
  const valueHighCandidates = [...availableSelections]
    .filter((s) => s.isValueBet && s.odds >= 1.95)
    .sort((a, b) => b.expectedValue - a.expectedValue);

  const fallbackValueCandidates = [...availableSelections]
    .filter((s) => s.odds >= 1.85)
    .sort((a, b) => b.expectedValue - a.expectedValue);

  const valuePick =
    valueHighCandidates.find((s) => !usedInSafe.has(s.selectionId)) ??
    valueHighCandidates[0] ??
    fallbackValueCandidates.find((s) => !usedInSafe.has(s.selectionId)) ??
    fallbackValueCandidates[0];

  if (valuePick) {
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
      title: "Ticket C — Valor / Retorno Alto",
      subtitle: "Selección EV+ con mayor margen matemático sobre Betano",
      selections: [valuePick],
      combinedOdds: valuePick.odds,
      stake: stakeC,
      potentialReturn: potentialReturnC,
      netProfit: netProfitC,
      confidencePct: valuePick.confidenceScore,
      expectedValuePct: Math.round(valuePick.expectedValue * 1000) / 10,
      kellyFractionUsed: balance > 0 ? Math.round((stakeC / balance) * 1000) / 10 : 0,
      rationale:
        "Stake reducido por Criterio de Kelly fraccionado: captura asimetría donde nuestra probabilidad real supera claramente a la cuota de Betano.",
    });
  }

  // Final daily cap guard across all 3 tickets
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
