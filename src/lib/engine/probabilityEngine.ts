import { normalizeTeamName } from "@/lib/formatters";
import type {
  BetanoOddsEntry,
  BetanoOutcome,
  EvaluatedSelection,
  MatchItem,
  MatchWithAnalysis,
  SportType,
  TeamRecentStats,
} from "@/types/betting";

/**
 * Computes a normalized form score in [0, 1] from last 5 matches (W=3, D=1, L=0),
 * applying slightly higher weight to more recent fixtures.
 */
function computeFormScore(stats: TeamRecentStats): number {
  if (stats.last5.length === 0) return 0.5;
  const weights = [0.14, 0.17, 0.2, 0.23, 0.26];
  let weightedSum = 0;
  let weightTotal = 0;

  stats.last5.forEach((result, idx) => {
    const w = weights[idx] ?? 0.2;
    const pts = result === "W" ? 1 : result === "D" ? 0.42 : 0;
    weightedSum += pts * w;
    weightTotal += w;
  });

  return weightTotal > 0 ? weightedSum / weightTotal : 0.5;
}

/** Poisson PMF: P(X = k) = (lambda^k * e^-lambda) / k! */
function poissonPmf(k: number, lambda: number): number {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let fact = 1;
  for (let i = 2; i <= k; i++) fact *= i;
  return (Math.pow(lambda, k) * Math.exp(-lambda)) / fact;
}

/** Standard normal cumulative distribution function using Abramowitz & Stegun approximation */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const p =
    d *
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}

function clampProb(p: number): number {
  return Math.min(0.92, Math.max(0.06, p));
}

interface FootballModelOutput {
  homeLambda: number;
  awayLambda: number;
  pHome: number;
  pDraw: number;
  pAway: number;
  matrix: number[][];
}

/**
 * Bivariate independent Poisson model calibrated with recent 5-match form,
 * venue splits (home/away win rates), and H2H goal/win history.
 */
function runFootballModel(match: MatchItem): FootballModelOutput {
  const { home, away, h2h } = match.stats;
  const homeForm = computeFormScore(home);
  const awayForm = computeFormScore(away);

  const leagueAvgGoals = 1.38;
  const homeAttack = home.avgScored / leagueAvgGoals;
  const awayDefense = away.avgConceded / leagueAvgGoals;
  const awayAttack = away.avgScored / leagueAvgGoals;
  const homeDefense = home.avgConceded / leagueAvgGoals;

  // Home advantage + form + venue split modifiers
  const homeFormAdj = 0.88 + homeForm * 0.24 + (home.venueWinRate - 0.5) * 0.16;
  const awayFormAdj = 0.88 + awayForm * 0.24 + (away.venueWinRate - 0.45) * 0.14;

  // H2H subtle nudge
  const h2hSample = Math.max(1, h2h.sampleSize);
  const h2hHomeEdge = (h2h.homeWins - h2h.awayWins) / h2hSample;

  const homeLambda = Math.min(
    3.6,
    Math.max(0.45, leagueAvgGoals * 1.1 * homeAttack * awayDefense * homeFormAdj * (1 + h2hHomeEdge * 0.08))
  );
  const awayLambda = Math.min(
    3.2,
    Math.max(0.38, leagueAvgGoals * 0.94 * awayAttack * homeDefense * awayFormAdj * (1 - h2hHomeEdge * 0.08))
  );

  // Build 0..7 goal probability matrix
  const maxGoals = 7;
  const matrix: number[][] = [];
  let pHome = 0;
  let pDraw = 0;
  let pAway = 0;

  for (let h = 0; h <= maxGoals; h++) {
    const row: number[] = [];
    const ph = poissonPmf(h, homeLambda);
    for (let a = 0; a <= maxGoals; a++) {
      const prob = ph * poissonPmf(a, awayLambda);
      row.push(prob);
      if (h > a) pHome += prob;
      else if (h === a) pDraw += prob;
      else pAway += prob;
    }
    matrix.push(row);
  }

  // Normalize residual mass (>7 goals)
  const totalMass = pHome + pDraw + pAway;
  pHome /= totalMass;
  pDraw /= totalMass;
  pAway /= totalMass;

  return { homeLambda, awayLambda, pHome, pDraw, pAway, matrix };
}

interface BasketballModelOutput {
  expectedHomePts: number;
  expectedAwayPts: number;
  expectedMargin: number;
  expectedTotal: number;
  pHome: number;
  pAway: number;
}

/**
 * NBA quantitative model based on offensive/defensive scoring averages,
 * home court advantage (+2.5 pts), recent 5-game form, venue win rate, and H2H total pace.
 */
function runBasketballModel(match: MatchItem): BasketballModelOutput {
  const { home, away, h2h } = match.stats;
  const homeForm = computeFormScore(home);
  const awayForm = computeFormScore(away);

  const rawHomePts = (home.avgScored + away.avgConceded) / 2;
  const rawAwayPts = (away.avgScored + home.avgConceded) / 2;

  const formDeltaPts = (homeForm - awayForm) * 4.2;
  const venueDeltaPts = (home.venueWinRate - away.venueWinRate) * 3.0;
  const h2hSample = Math.max(1, h2h.sampleSize);
  const h2hDeltaPts = ((h2h.homeWins - h2h.awayWins) / h2hSample) * 1.8;

  const homeCourtAdvantage = 2.4;

  // Blend total pace slightly with H2H average total
  const rawTotal = rawHomePts + rawAwayPts;
  const blendedTotal = h2h.avgTotal > 150 ? rawTotal * 0.78 + h2h.avgTotal * 0.22 : rawTotal;
  const expectedMargin =
    rawHomePts - rawAwayPts + homeCourtAdvantage + formDeltaPts + venueDeltaPts + h2hDeltaPts;

  const expectedHomePts = (blendedTotal + expectedMargin) / 2;
  const expectedAwayPts = (blendedTotal - expectedMargin) / 2;

  // NBA margin standard deviation ~11.6 points
  const marginSigma = 11.6;
  const pHome = clampProb(normalCdf(expectedMargin / marginSigma));
  const pAway = 1 - pHome;

  return {
    expectedHomePts,
    expectedAwayPts,
    expectedMargin,
    expectedTotal: blendedTotal,
    pHome,
    pAway,
  };
}

function estimateOutcomeProbability(
  match: MatchItem,
  outcome: BetanoOutcome,
  footballModel: FootballModelOutput | null,
  basketballModel: BasketballModelOutput | null
): { prob: number; reasoning: string } {
  const { home, away, h2h } = match.stats;

  if (match.sport === "football" && footballModel) {
    const { homeLambda, awayLambda, pHome, pDraw, pAway, matrix } = footballModel;
    const totalLambda = homeLambda + awayLambda;

    if (outcome.marketType === "h2h") {
      if (outcome.side === "home") {
        return {
          prob: clampProb(pHome),
          reasoning: `xG proyectado ${homeLambda.toFixed(2)} vs ${awayLambda.toFixed(2)} · Local ${Math.round(home.venueWinRate * 100)}% victorias · H2H ${h2h.homeWins}-${h2h.draws}-${h2h.awayWins}`,
        };
      }
      if (outcome.side === "away") {
        return {
          prob: clampProb(pAway),
          reasoning: `Visitante promedia ${away.avgScored.toFixed(1)} goles y racha ${away.last5.join("")} · xG ${awayLambda.toFixed(2)}`,
        };
      }
      return {
        prob: clampProb(pDraw),
        reasoning: `Balance parejo (xG ${homeLambda.toFixed(2)}-${awayLambda.toFixed(2)}) con ${h2h.draws} empates previos`,
      };
    }

    if (outcome.marketType === "totals") {
      const line = outcome.point ?? 2.5;
      let pOver = 0;
      let pUnder = 0;
      for (let h = 0; h < matrix.length; h++) {
        for (let a = 0; a < matrix[h].length; a++) {
          const totalGoals = h + a;
          if (totalGoals > line) pOver += matrix[h][a];
          else if (totalGoals < line) pUnder += matrix[h][a];
          else {
            // Half push credit for integer lines
            pOver += matrix[h][a] * 0.5;
            pUnder += matrix[h][a] * 0.5;
          }
        }
      }
      const prob = outcome.side === "over" ? clampProb(pOver) : clampProb(pUnder);
      return {
        prob,
        reasoning: `Goles esperados combinados: ${totalLambda.toFixed(2)} (H2H prom. ${h2h.avgTotal.toFixed(1)}) frente a línea ${line}`,
      };
    }

    if (outcome.marketType === "spreads") {
      const point = outcome.point ?? -0.5;
      let pCover = 0;
      for (let h = 0; h < matrix.length; h++) {
        for (let a = 0; a < matrix[h].length; a++) {
          const diff = outcome.side === "home" ? h - a + point : a - h + point;
          if (diff > 0) pCover += matrix[h][a];
          else if (diff === 0) pCover += matrix[h][a] * 0.5;
        }
      }
      return {
        prob: clampProb(pCover),
        reasoning: `Diferencia esperada ${(homeLambda - awayLambda).toFixed(2)} goles · Hándicap ${point > 0 ? `+${point}` : point}`,
      };
    }
  }

  if (match.sport === "basketball" && basketballModel) {
    const { expectedMargin, expectedTotal, pHome, pAway } = basketballModel;
    const marginSigma = 11.6;
    const totalSigma = 16.2;

    if (outcome.marketType === "h2h") {
      if (outcome.side === "home") {
        return {
          prob: clampProb(pHome),
          reasoning: `Margen proyectado ${expectedMargin >= 0 ? "+" : ""}${expectedMargin.toFixed(1)} pts · Local ${Math.round(home.venueWinRate * 100)}% en casa`,
        };
      }
      return {
        prob: clampProb(pAway),
        reasoning: `Visitante promedia ${away.avgScored.toFixed(1)} pts/pj (racha ${away.last5.join("")}) · Margen ${(-expectedMargin).toFixed(1)} pts`,
      };
    }

    if (outcome.marketType === "totals") {
      const line = outcome.point ?? 224.5;
      const pOver = clampProb(1 - normalCdf((line - expectedTotal) / totalSigma));
      const prob = outcome.side === "over" ? pOver : clampProb(1 - pOver);
      return {
        prob,
        reasoning: `Ritmo proyectado ${expectedTotal.toFixed(1)} pts totales (H2H prom. ${h2h.avgTotal.toFixed(1)}) vs línea ${line}`,
      };
    }

    if (outcome.marketType === "spreads") {
      const point = outcome.point ?? -3.5;
      // If home has spread -4.5, home needs (home - away) + (-4.5) > 0 => margin > 4.5
      // If away has spread +4.5, away needs (away - home) + 4.5 > 0 => -margin + 4.5 > 0
      const adjustedMean =
        outcome.side === "home" ? expectedMargin + point : -expectedMargin + point;
      const prob = clampProb(normalCdf(adjustedMean / marginSigma));
      return {
        prob,
        reasoning: `Margen proyectado ${expectedMargin >= 0 ? "+" : ""}${expectedMargin.toFixed(1)} pts frente al spread ${point > 0 ? `+${point}` : point}`,
      };
    }
  }

  // Fallback generic calibration
  const implied = 1 / outcome.odds;
  return {
    prob: clampProb(implied),
    reasoning: "Estimación calibrada con línea de mercado",
  };
}

/**
 * Evaluates a single match against Betano odds, computes estimated probability,
 * implied probability (1 / odds), Value Bet (EV+) flag, and confidence score.
 * Sorts selections by highest estimated probability first.
 */
export function evaluateMatchMarkets(
  match: MatchItem,
  oddsEntry?: BetanoOddsEntry
): MatchWithAnalysis {
  if (!oddsEntry || !oddsEntry.availableOnBetano || oddsEntry.outcomes.length === 0) {
    return {
      ...match,
      availableOnBetano: false,
      oddsLastUpdated: oddsEntry?.lastUpdated ?? null,
      selections: [],
      bestSelection: null,
      valueBetCount: 0,
    };
  }

  const footballModel = match.sport === "football" ? runFootballModel(match) : null;
  const basketballModel = match.sport === "basketball" ? runBasketballModel(match) : null;

  const matchLabel = `${match.homeTeam} vs ${match.awayTeam}`;

  const evaluated: EvaluatedSelection[] = oddsEntry.outcomes.map((outcome) => {
    const { prob: rawProb, reasoning } = estimateOutcomeProbability(
      match,
      outcome,
      footballModel,
      basketballModel
    );

    const impliedProb = 1 / outcome.odds;
    // Slight Bayesian shrinkage toward market (18%) to avoid overconfident tail noise
    const estimatedProb = clampProb(rawProb * 0.82 + impliedProb * 0.18);
    const edge = estimatedProb - impliedProb;
    const expectedValue = estimatedProb * outcome.odds - 1;
    const isValueBet = edge >= 0.02 && expectedValue >= 0.03;

    // Confidence score (0..96) combining probability strength and value edge
    const confidenceScore = Math.round(
      Math.min(96, Math.max(28, estimatedProb * 86 + Math.max(0, edge) * 95))
    );

    return {
      ...outcome,
      matchLabel,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      sport: match.sport,
      league: match.league,
      commenceTime: match.commenceTime,
      estimatedProb,
      impliedProb,
      edge,
      expectedValue,
      isValueBet,
      confidenceScore,
      reasoning,
    };
  });

  // Sort markets by highest estimated probability (Requirement 2.4)
  evaluated.sort((a, b) => b.estimatedProb - a.estimatedProb || b.expectedValue - a.expectedValue);

  const valueBetCount = evaluated.filter((s) => s.isValueBet).length;
  // Best pick prioritizes EV+ with strong probability, otherwise highest probability pick
  const bestSelection =
    [...evaluated].sort((a, b) => {
      const scoreA = a.estimatedProb * 0.65 + Math.max(0, a.expectedValue) * 1.4;
      const scoreB = b.estimatedProb * 0.65 + Math.max(0, b.expectedValue) * 1.4;
      return scoreB - scoreA;
    })[0] ?? null;

  return {
    ...match,
    availableOnBetano: true,
    oddsLastUpdated: oddsEntry.lastUpdated,
    selections: evaluated,
    bestSelection,
    valueBetCount,
  };
}

export function analyzeMatchesWithOdds(
  matches: MatchItem[],
  oddsByMatch: Record<string, BetanoOddsEntry>
): MatchWithAnalysis[] {
  return matches.map((match) => {
    const normKey = `${normalizeTeamName(match.homeTeam)}__${normalizeTeamName(match.awayTeam)}`;
    const oddsEntry = oddsByMatch[match.id] ?? oddsByMatch[normKey];
    return evaluateMatchMarkets(match, oddsEntry);
  });
}

export function getAllValueBets(analyzedMatches: MatchWithAnalysis[]): EvaluatedSelection[] {
  return analyzedMatches
    .flatMap((m) => m.selections)
    .filter((s) => s.isValueBet)
    .sort((a, b) => b.expectedValue - a.expectedValue);
}

export function getSportLabel(sport: SportType): string {
  return sport === "football" ? "Fútbol" : "NBA / Baloncesto";
}
