import {
  DEFAULT_TIMEZONE,
  getPeruDayLabel,
  normalizeTeamName,
  teamsMatchFlexibly,
} from "@/lib/formatters";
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

function runFootballModel(match: MatchItem): FootballModelOutput {
  const { home, away, h2h } = match.stats;
  const homeForm = computeFormScore(home);
  const awayForm = computeFormScore(away);

  const leagueAvgGoals = 1.38;
  const homeAttack = home.avgScored / leagueAvgGoals;
  const awayDefense = away.avgConceded / leagueAvgGoals;
  const awayAttack = away.avgScored / leagueAvgGoals;
  const homeDefense = home.avgConceded / leagueAvgGoals;

  const homeFormAdj = 0.88 + homeForm * 0.24 + (home.venueWinRate - 0.5) * 0.16;
  const awayFormAdj = 0.88 + awayForm * 0.24 + (away.venueWinRate - 0.45) * 0.14;

  const h2hSample = Math.max(1, h2h.sampleSize);
  const h2hHomeEdge = (h2h.homeWins - h2h.awayWins) / h2hSample;

  const homeLambda = Math.min(
    3.6,
    Math.max(
      0.45,
      leagueAvgGoals * 1.1 * homeAttack * awayDefense * homeFormAdj * (1 + h2hHomeEdge * 0.08)
    )
  );
  const awayLambda = Math.min(
    3.2,
    Math.max(
      0.38,
      leagueAvgGoals * 0.94 * awayAttack * homeDefense * awayFormAdj * (1 - h2hHomeEdge * 0.08)
    )
  );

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

  const rawTotal = rawHomePts + rawAwayPts;
  const blendedTotal = h2h.avgTotal > 150 ? rawTotal * 0.78 + h2h.avgTotal * 0.22 : rawTotal;
  const expectedMargin =
    rawHomePts - rawAwayPts + homeCourtAdvantage + formDeltaPts + venueDeltaPts + h2hDeltaPts;

  const expectedHomePts = (blendedTotal + expectedMargin) / 2;
  const expectedAwayPts = (blendedTotal - expectedMargin) / 2;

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

/**
 * Computes vig-free (no-vig) probabilities for every outcome grouped by market + line,
 * using power normalization (Shin-like favorite-longshot calibration) when API-Football
 * statistics are unavailable (e.g. NBA or leagues directly from The Odds API).
 */
function computeNoVigProbMap(
  outcomes: BetanoOutcome[]
): Map<string, { prob: number; overroundPct: number }> {
  const groups = new Map<string, BetanoOutcome[]>();

  for (const o of outcomes) {
    const lineKey = o.marketType === "h2h" ? "main" : String(o.point ?? "main");
    const groupKey = `${o.marketType}:${lineKey}`;
    const list = groups.get(groupKey) ?? [];
    list.push(o);
    groups.set(groupKey, list);
  }

  const result = new Map<string, { prob: number; overroundPct: number }>();

  for (const group of groups.values()) {
    const rawImplied = group.map((o) => 1 / o.odds);
    const sumRaw = rawImplied.reduce((a, b) => a + b, 0);
    const overroundPct = Math.max(0, (sumRaw - 1) * 100);

    if (group.length >= 2 && sumRaw > 0.85) {
      // Mild power exponent (1.035) reflects empirical favorite-longshot margin skew
      const powered = rawImplied.map((q) => Math.pow(q, 1.035));
      const sumPowered = powered.reduce((a, b) => a + b, 0);
      group.forEach((o, idx) => {
        result.set(o.selectionId, {
          prob: clampProb(powered[idx] / sumPowered),
          overroundPct,
        });
      });
    } else {
      // Single-sided market fallback: strip standard ~4.5% sportsbook vig
      group.forEach((o) => {
        const implied = 1 / o.odds;
        result.set(o.selectionId, {
          prob: clampProb(implied / 1.045),
          overroundPct: 4.5,
        });
      });
    }
  }

  return result;
}

function estimateOutcomeProbability(
  match: MatchItem,
  outcome: BetanoOutcome,
  footballModel: FootballModelOutput | null,
  basketballModel: BasketballModelOutput | null,
  noVigMap: Map<string, { prob: number; overroundPct: number }>
): { prob: number; reasoning: string; isNoVigOnly: boolean } {
  const noVig = noVigMap.get(outcome.selectionId);

  // Use no-vig market probability when match came from The Odds API without API-Football stats
  if (match.statsSource === "no_vig_market" && noVig) {
    const sourceText = outcome.bookmakerLabel || "Consenso Mercado";
    return {
      prob: noVig.prob,
      reasoning: `Probabilidad sin margen (no-vig) · Overround ${noVig.overroundPct.toFixed(1)}% · ${sourceText}`,
      isNoVigOnly: true,
    };
  }

  const { home, away, h2h } = match.stats;

  if (match.sport === "football" && footballModel) {
    const { homeLambda, awayLambda, pHome, pDraw, pAway, matrix } = footballModel;
    const totalLambda = homeLambda + awayLambda;

    if (outcome.marketType === "h2h") {
      if (outcome.side === "home") {
        return {
          prob: clampProb(pHome),
          reasoning: `xG proyectado ${homeLambda.toFixed(2)} vs ${awayLambda.toFixed(2)} · Local ${Math.round(home.venueWinRate * 100)}% victorias · H2H ${h2h.homeWins}-${h2h.draws}-${h2h.awayWins}`,
          isNoVigOnly: false,
        };
      }
      if (outcome.side === "away") {
        return {
          prob: clampProb(pAway),
          reasoning: `Visitante promedia ${away.avgScored.toFixed(1)} goles y racha ${away.last5.join("")} · xG ${awayLambda.toFixed(2)}`,
          isNoVigOnly: false,
        };
      }
      return {
        prob: clampProb(pDraw),
        reasoning: `Balance parejo (xG ${homeLambda.toFixed(2)}-${awayLambda.toFixed(2)}) con ${h2h.draws} empates previos`,
        isNoVigOnly: false,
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
            pOver += matrix[h][a] * 0.5;
            pUnder += matrix[h][a] * 0.5;
          }
        }
      }
      const prob = outcome.side === "over" ? clampProb(pOver) : clampProb(pUnder);
      return {
        prob,
        reasoning: `Goles esperados combinados: ${totalLambda.toFixed(2)} (H2H prom. ${h2h.avgTotal.toFixed(1)}) frente a línea ${line}`,
        isNoVigOnly: false,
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
        isNoVigOnly: false,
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
          isNoVigOnly: false,
        };
      }
      return {
        prob: clampProb(pAway),
        reasoning: `Visitante promedia ${away.avgScored.toFixed(1)} pts/pj (racha ${away.last5.join("")}) · Margen ${(-expectedMargin).toFixed(1)} pts`,
        isNoVigOnly: false,
      };
    }

    if (outcome.marketType === "totals") {
      const line = outcome.point ?? 224.5;
      const pOver = clampProb(1 - normalCdf((line - expectedTotal) / totalSigma));
      const prob = outcome.side === "over" ? pOver : clampProb(1 - pOver);
      return {
        prob,
        reasoning: `Ritmo proyectado ${expectedTotal.toFixed(1)} pts totales (H2H prom. ${h2h.avgTotal.toFixed(1)}) vs línea ${line}`,
        isNoVigOnly: false,
      };
    }

    if (outcome.marketType === "spreads") {
      const point = outcome.point ?? -3.5;
      const adjustedMean =
        outcome.side === "home" ? expectedMargin + point : -expectedMargin + point;
      const prob = clampProb(normalCdf(adjustedMean / marginSigma));
      return {
        prob,
        reasoning: `Margen proyectado ${expectedMargin >= 0 ? "+" : ""}${expectedMargin.toFixed(1)} pts frente al spread ${point > 0 ? `+${point}` : point}`,
        isNoVigOnly: false,
      };
    }
  }

  if (noVig) {
    return {
      prob: noVig.prob,
      reasoning: `Probabilidad sin margen (no-vig) · Overround ${noVig.overroundPct.toFixed(1)}%`,
      isNoVigOnly: true,
    };
  }

  return {
    prob: clampProb(1 / outcome.odds),
    reasoning: "Estimación calibrada con línea de mercado",
    isNoVigOnly: true,
  };
}

/**
 * Evaluates a single match against its odds entry (Betano direct or Market Reference consensus),
 * computing estimated probability, implied probability (1/odds), EV+, and selection tags.
 */
export function evaluateMatchMarkets(
  match: MatchItem,
  oddsEntry?: BetanoOddsEntry,
  todayKeyLima?: string,
  timeZone: string = DEFAULT_TIMEZONE
): MatchWithAnalysis {
  const dayLabel =
    match.dayLabel ??
    (todayKeyLima ? getPeruDayLabel(match.commenceTime, todayKeyLima, timeZone) : "Hoy");

  if (!oddsEntry || oddsEntry.outcomes.length === 0) {
    return {
      ...match,
      dayLabel,
      availableOnBetano: false,
      oddsSource: "none",
      bookmakerLabel: "Sin cuotas",
      hasOdds: false,
      oddsLastUpdated: oddsEntry?.lastUpdated ?? null,
      selections: [],
      bestSelection: null,
      valueBetCount: 0,
    };
  }

  const effectiveOddsSource: "betano" | "reference" =
    oddsEntry.oddsSource === "betano" || oddsEntry.availableOnBetano ? "betano" : "reference";
  const effectiveBookLabel =
    oddsEntry.bookmakerLabel || (effectiveOddsSource === "betano" ? "Betano" : "Ref. Mercado");

  const useStatsModels = match.statsSource !== "no_vig_market";
  const footballModel = useStatsModels && match.sport === "football" ? runFootballModel(match) : null;
  const basketballModel =
    useStatsModels && match.sport === "basketball" ? runBasketballModel(match) : null;
  const noVigMap = computeNoVigProbMap(oddsEntry.outcomes);

  const matchLabel = `${match.homeTeam} vs ${match.awayTeam}`;

  const evaluated: EvaluatedSelection[] = oddsEntry.outcomes.map((outcome) => {
    const { prob: rawProb, reasoning, isNoVigOnly } = estimateOutcomeProbability(
      match,
      outcome,
      footballModel,
      basketballModel,
      noVigMap
    );

    const impliedProb = 1 / outcome.odds;
    // For statistical models apply 18% Bayesian market shrinkage; for pure no-vig use exact no-vig probability
    const estimatedProb = isNoVigOnly
      ? clampProb(rawProb)
      : clampProb(rawProb * 0.82 + impliedProb * 0.18);

    const edge = estimatedProb - impliedProb;
    const expectedValue = estimatedProb * outcome.odds - 1;
    const isValueBet = edge >= 0.015 && expectedValue >= 0.02;

    const selectionTag: "value_ev" | "high_prob" | "standard" = isValueBet
      ? "value_ev"
      : estimatedProb >= 0.56
        ? "high_prob"
        : "standard";

    const confidenceScore = Math.round(
      Math.min(96, Math.max(30, estimatedProb * 88 + Math.max(0, edge) * 90))
    );

    return {
      ...outcome,
      matchId: match.id,
      selectionId: outcome.selectionId.startsWith(match.id)
        ? outcome.selectionId
        : `${match.id}:${outcome.marketType}:${outcome.side}:${outcome.point ?? "main"}`,
      oddsSource: effectiveOddsSource,
      bookmakerLabel: outcome.bookmakerLabel || effectiveBookLabel,
      matchLabel,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      sport: match.sport,
      league: match.league,
      commenceTime: match.commenceTime,
      dayLabel,
      estimatedProb,
      impliedProb,
      edge,
      expectedValue,
      isValueBet,
      selectionTag,
      confidenceScore,
      reasoning,
    };
  });

  // Sort selections by highest estimated probability first
  evaluated.sort((a, b) => b.estimatedProb - a.estimatedProb || b.expectedValue - a.expectedValue);

  const valueBetCount = evaluated.filter((s) => s.isValueBet).length;
  const bestSelection =
    [...evaluated].sort((a, b) => {
      const scoreA = a.estimatedProb * 0.7 + Math.max(-0.08, a.expectedValue) * 1.25;
      const scoreB = b.estimatedProb * 0.7 + Math.max(-0.08, b.expectedValue) * 1.25;
      return scoreB - scoreA;
    })[0] ?? null;

  return {
    ...match,
    dayLabel,
    availableOnBetano: effectiveOddsSource === "betano",
    oddsSource: effectiveOddsSource,
    bookmakerLabel: effectiveBookLabel,
    hasOdds: evaluated.length > 0,
    oddsLastUpdated: oddsEntry.lastUpdated,
    selections: evaluated,
    bestSelection,
    valueBetCount,
  };
}

function buildSynthesizedMatchFromOdds(
  entry: BetanoOddsEntry,
  todayKeyLima?: string,
  timeZone: string = DEFAULT_TIMEZONE
): MatchItem {
  const sport: SportType = entry.sport ?? "football";
  const commenceTime = entry.commenceTime ?? new Date().toISOString();
  const dayLabel = todayKeyLima
    ? getPeruDayLabel(commenceTime, todayKeyLima, timeZone)
    : "Hoy";

  return {
    id: entry.matchId,
    externalId: entry.matchId,
    sport,
    league: entry.league ?? (sport === "basketball" ? "NBA" : "Fútbol Internacional"),
    leagueCountry: entry.leagueCountry ?? (sport === "basketball" ? "EE. UU." : "Internacional"),
    homeTeam: entry.homeTeam,
    awayTeam: entry.awayTeam,
    commenceTime,
    status:
      new Date(commenceTime).getTime() <= Date.now() ? "live" : "scheduled",
    statsSource: "no_vig_market",
    dayLabel,
    stats: {
      home: {
        last5: [],
        venueWinRate: 0.5,
        avgScored: sport === "basketball" ? 112 : 1.4,
        avgConceded: sport === "basketball" ? 112 : 1.3,
        powerIndex: 75,
      },
      away: {
        last5: [],
        venueWinRate: 0.5,
        avgScored: sport === "basketball" ? 112 : 1.25,
        avgConceded: sport === "basketball" ? 112 : 1.35,
        powerIndex: 75,
      },
      h2h: {
        homeWins: 0,
        draws: 0,
        awayWins: 0,
        avgTotal: sport === "basketball" ? 224 : 2.5,
        sampleSize: 0,
      },
    },
  };
}

/**
 * Cross-matches fixtures from API-Football with odds from The Odds API using flexible
 * team name matching (accents, FC/CF/SC affixes, aliases, partial tokens).
 * Any live event from The Odds API without a corresponding API-Football fixture
 * (e.g., NBA or uncovered leagues) is synthesized with no-vig probability calculation
 * so the daily slate is never empty.
 */
export function analyzeMatchesWithOdds(
  matches: MatchItem[],
  oddsByMatch: Record<string, BetanoOddsEntry>,
  oddsEntries?: BetanoOddsEntry[],
  todayKeyLima?: string,
  timeZone: string = DEFAULT_TIMEZONE
): MatchWithAnalysis[] {
  // Build unique list of available odds entries
  const uniqueEntriesMap = new Map<string, BetanoOddsEntry>();
  const sourceList = oddsEntries && oddsEntries.length > 0 ? oddsEntries : Object.values(oddsByMatch);
  for (const entry of sourceList) {
    if (!entry || !entry.matchId) continue;
    uniqueEntriesMap.set(entry.matchId, entry);
  }
  const allOddsEntries = Array.from(uniqueEntriesMap.values());
  const matchedOddsIds = new Set<string>();

  const analyzedFromMatches: MatchWithAnalysis[] = matches.map((match) => {
    const normKey = `${normalizeTeamName(match.homeTeam)}__${normalizeTeamName(match.awayTeam)}`;
    let oddsEntry: BetanoOddsEntry | undefined =
      oddsByMatch[match.id] ?? oddsByMatch[normKey];

    // Flexible fuzzy matching across all live odds entries when exact ID/key misses
    if (!oddsEntry) {
      oddsEntry = allOddsEntries.find((candidate) => {
        if (matchedOddsIds.has(candidate.matchId)) return false;
        if (candidate.sport && candidate.sport !== match.sport) return false;
        return (
          teamsMatchFlexibly(match.homeTeam, candidate.homeTeam) &&
          teamsMatchFlexibly(match.awayTeam, candidate.awayTeam)
        );
      });
    }

    if (oddsEntry) {
      matchedOddsIds.add(oddsEntry.matchId);
    }

    return evaluateMatchMarkets(match, oddsEntry, todayKeyLima, timeZone);
  });

  // Synthesize any unmatched live odds events (NBA, leagues outside API-Football) using no-vig model
  const synthesizedFromOdds: MatchWithAnalysis[] = [];
  for (const entry of allOddsEntries) {
    if (matchedOddsIds.has(entry.matchId)) continue;
    if (!entry.outcomes || entry.outcomes.length === 0) continue;

    // Avoid duplicating a team pair already present in matches
    const alreadyExists = matches.some(
      (m) =>
        teamsMatchFlexibly(m.homeTeam, entry.homeTeam) &&
        teamsMatchFlexibly(m.awayTeam, entry.awayTeam)
    );
    if (alreadyExists) continue;

    const syntheticMatch = buildSynthesizedMatchFromOdds(entry, todayKeyLima, timeZone);
    synthesizedFromOdds.push(
      evaluateMatchMarkets(syntheticMatch, entry, todayKeyLima, timeZone)
    );
  }

  const combined = [...analyzedFromMatches, ...synthesizedFromOdds];

  // Order: matches with odds first (Betano -> Reference -> None), then earliest kickoff
  combined.sort((a, b) => {
    const rank = (m: MatchWithAnalysis) =>
      m.oddsSource === "betano" ? 0 : m.oddsSource === "reference" ? 1 : 2;
    const diffRank = rank(a) - rank(b);
    if (diffRank !== 0) return diffRank;
    return new Date(a.commenceTime).getTime() - new Date(b.commenceTime).getTime();
  });

  return combined;
}

export function getAllValueBets(
  analyzedMatches: MatchWithAnalysis[],
  includeReferenceOdds = true
): EvaluatedSelection[] {
  return analyzedMatches
    .filter((m) => (includeReferenceOdds ? m.hasOdds : m.oddsSource === "betano"))
    .flatMap((m) => m.selections)
    .filter((s) => s.isValueBet)
    .sort((a, b) => b.expectedValue - a.expectedValue);
}

/**
 * Returns top opportunities: strict EV+ Value Bets first, and falls back to
 * highest-probability / lowest-margin selections if no strict EV+ picks exist.
 */
export function getTopOpportunities(
  analyzedMatches: MatchWithAnalysis[],
  includeReferenceOdds = true,
  limit = 3
): { selections: EvaluatedSelection[]; isFallbackHighProb: boolean } {
  const evPicks = getAllValueBets(analyzedMatches, includeReferenceOdds);
  if (evPicks.length > 0) {
    return { selections: evPicks.slice(0, limit), isFallbackHighProb: false };
  }

  const allPicks = analyzedMatches
    .filter((m) => (includeReferenceOdds ? m.hasOdds : m.oddsSource === "betano"))
    .flatMap((m) => m.selections)
    .filter((s) => s.odds >= 1.18 && s.odds <= 2.4)
    .sort(
      (a, b) =>
        b.estimatedProb * 0.75 +
        b.expectedValue * 0.8 -
        (a.estimatedProb * 0.75 + a.expectedValue * 0.8)
    );

  // Deduplicate to 1 top pick per match
  const unique: EvaluatedSelection[] = [];
  const usedMatches = new Set<string>();
  for (const pick of allPicks) {
    if (unique.length >= limit) break;
    if (usedMatches.has(pick.matchId)) continue;
    unique.push(pick);
    usedMatches.add(pick.matchId);
  }

  return { selections: unique, isFallbackHighProb: true };
}

export function getSportLabel(sport: SportType): string {
  return sport === "football" ? "Fútbol" : "NBA / Baloncesto";
}
