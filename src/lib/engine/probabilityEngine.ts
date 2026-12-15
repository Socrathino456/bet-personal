import {
  DEFAULT_TIMEZONE,
  getMarketCategory,
  getPeruDayLabel,
  getSportPriorityRank,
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
  let logFact = 0;
  for (let i = 2; i <= k; i++) logFact += Math.log(i);
  return Math.exp(k * Math.log(lambda) - lambda - logFact);
}

/** Poisson upper tail: P(X > line) for half-integer or integer threshold */
function poissonOver(line: number, lambda: number): number {
  const maxUnder = Math.floor(line);
  let pUnderOrEq = 0;
  for (let k = 0; k <= maxUnder; k++) {
    pUnderOrEq += poissonPmf(k, lambda);
  }
  return Math.max(0.05, Math.min(0.95, 1 - pUnderOrEq));
}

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

function computeMinProfitableOdds(prob: number, marginBuffer = 1.04): number {
  const safeProb = Math.max(0.1, Math.min(0.93, prob));
  return Math.max(1.12, Math.round((marginBuffer / safeProb) * 100) / 100);
}

interface FootballModelOutput {
  homeLambda: number;
  awayLambda: number;
  pHome: number;
  pDraw: number;
  pAway: number;
  pBttsYes: number;
  expectedCorners: number;
  expectedCards: number;
  expectedTotalSot: number;
  expectedHomeSot: number;
  expectedAwaySot: number;
  matrix: number[][];
}

function buildGoalMatrix(homeLambda: number, awayLambda: number) {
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

  return { matrix, pHome, pDraw, pAway };
}

function runFootballModel(
  match: MatchItem,
  noVigMap: Map<string, { prob: number; overroundPct: number }>,
  baseOutcomes: BetanoOutcome[]
): FootballModelOutput {
  let homeLambda: number;
  let awayLambda: number;

  if (match.statsSource === "no_vig_market") {
    // Infer goal expectation directly from market Totals + H2H no-vig probabilities
    const h2hHome = baseOutcomes.find((o) => o.marketType === "h2h" && o.side === "home");
    const h2hAway = baseOutcomes.find((o) => o.marketType === "h2h" && o.side === "away");
    const h2hDraw = baseOutcomes.find((o) => o.marketType === "h2h" && o.side === "draw");
    const over25 = baseOutcomes.find(
      (o) => o.marketType === "totals" && o.side === "over" && o.point === 2.5
    );

    const pH = h2hHome ? (noVigMap.get(h2hHome.selectionId)?.prob ?? 0.42) : 0.42;
    const pA = h2hAway ? (noVigMap.get(h2hAway.selectionId)?.prob ?? 0.3) : 0.3;
    const pD = h2hDraw ? (noVigMap.get(h2hDraw.selectionId)?.prob ?? 0.28) : 0.28;

    const pOver25 = over25 ? (noVigMap.get(over25.selectionId)?.prob ?? 0.5) : 0.5;
    // Calibrate total expected goals lambda from Over 2.5 implied prob
    const totalLambda = Math.min(3.75, Math.max(1.85, 1.65 + pOver25 * 2.15));
    const homeShare = Math.min(
      0.74,
      Math.max(0.28, (pH + 0.5 * pD) / Math.max(0.01, pH + pD + pA))
    );
    homeLambda = Math.max(0.55, totalLambda * homeShare);
    awayLambda = Math.max(0.45, totalLambda * (1 - homeShare));
  } else {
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

    homeLambda = Math.min(
      3.6,
      Math.max(
        0.45,
        leagueAvgGoals * 1.1 * homeAttack * awayDefense * homeFormAdj * (1 + h2hHomeEdge * 0.08)
      )
    );
    awayLambda = Math.min(
      3.2,
      Math.max(
        0.38,
        leagueAvgGoals * 0.94 * awayAttack * homeDefense * awayFormAdj * (1 - h2hHomeEdge * 0.08)
      )
    );
  }

  const { matrix, pHome, pDraw, pAway } = buildGoalMatrix(homeLambda, awayLambda);
  const totalLambda = homeLambda + awayLambda;
  const pBttsYes = clampProb((1 - Math.exp(-homeLambda)) * (1 - Math.exp(-awayLambda)));

  const { home, away } = match.stats;
  const dominance = Math.abs(pHome - pAway);

  // Expected Corners: use recent team averages when available, else derive from xG & dominance
  const expectedCorners =
    home.avgCornersFor && away.avgCornersFor && home.avgCornersAgainst && away.avgCornersAgainst
      ? (home.avgCornersFor + away.avgCornersAgainst) / 2 +
        (away.avgCornersFor + home.avgCornersAgainst) / 2
      : Math.min(12.2, Math.max(7.6, 8.6 + (totalLambda - 2.4) * 0.85 + dominance * 1.65));

  // Expected Cards: closer matches & higher card-prone teams produce more bookings
  const expectedCards =
    home.avgCards && away.avgCards
      ? home.avgCards + away.avgCards + (1 - dominance) * 0.45
      : Math.min(6.2, Math.max(3.3, 4.0 + (1 - dominance) * 0.95));

  // Expected Shots on Target: team averages or derived via ~30% goal-to-SoT conversion ratio
  const expectedHomeSot =
    home.avgShotsOnTargetFor && away.avgShotsOnTargetAgainst
      ? (home.avgShotsOnTargetFor + away.avgShotsOnTargetAgainst) / 2
      : Math.min(7.8, Math.max(2.6, homeLambda / 0.31 + 0.3));

  const expectedAwaySot =
    away.avgShotsOnTargetFor && home.avgShotsOnTargetAgainst
      ? (away.avgShotsOnTargetFor + home.avgShotsOnTargetAgainst) / 2
      : Math.min(6.8, Math.max(2.2, awayLambda / 0.31 + 0.2));

  return {
    homeLambda,
    awayLambda,
    pHome,
    pDraw,
    pAway,
    pBttsYes,
    expectedCorners,
    expectedCards,
    expectedTotalSot: expectedHomeSot + expectedAwaySot,
    expectedHomeSot,
    expectedAwaySot,
    matrix,
  };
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

function computeNoVigProbMap(
  outcomes: BetanoOutcome[]
): Map<string, { prob: number; overroundPct: number }> {
  const groups = new Map<string, BetanoOutcome[]>();

  for (const o of outcomes) {
    if (o.isSpecialEstimate) continue;
    const lineKey =
      o.marketType === "h2h" || o.marketType === "btts" || o.marketType === "double_chance"
        ? "main"
        : String(o.point ?? "main");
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
      const powered = rawImplied.map((q) => Math.pow(q, 1.035));
      const sumPowered = powered.reduce((a, b) => a + b, 0);
      group.forEach((o, idx) => {
        result.set(o.selectionId, {
          prob: clampProb(powered[idx] / sumPowered),
          overroundPct,
        });
      });
    } else {
      group.forEach((o) => {
        result.set(o.selectionId, {
          prob: clampProb((1 / o.odds) / 1.045),
          overroundPct: 4.5,
        });
      });
    }
  }

  return result;
}

/**
 * Expands football outcomes with:
 * 1. Exact Dutching Double Chance (1X, X2, 12) computed from real 1X2 odds if absent
 * 2. Missing Goals lines (+1.5, +2.5, -3.5) and BTTS (Sí/No)
 * 3. Special Statistical Markets (Corners +8.5/+9.5, Cards +3.5/+4.5, Shots on Target)
 *    marked as `isSpecialEstimate: true` with minimum profitable odds when live API odds are absent.
 */
function expandFootballMarkets(
  match: MatchItem,
  realOutcomes: BetanoOutcome[],
  footballModel: FootballModelOutput,
  defaultSource: "betano" | "reference",
  defaultBookLabel: string
): BetanoOutcome[] {
  const merged = [...realOutcomes];
  const existingIds = new Set(merged.map((o) => o.selectionId));
  const hasMarketSide = (marketType: string, side: string, point?: number) =>
    merged.some(
      (o) =>
        o.marketType === marketType &&
        o.side === side &&
        (point === undefined || o.point === point)
    );

  // 1. Exact Double Chance (1X, X2, 12) derived mathematically from real 1X2 odds
  const h2hHome = realOutcomes.find((o) => o.marketType === "h2h" && o.side === "home");
  const h2hDraw = realOutcomes.find((o) => o.marketType === "h2h" && o.side === "draw");
  const h2hAway = realOutcomes.find((o) => o.marketType === "h2h" && o.side === "away");

  const dutchOdds = (o1: number, o2: number) =>
    Number((1 / (1 / o1 + 1 / o2)).toFixed(2));

  if (h2hHome && h2hDraw && !hasMarketSide("double_chance", "1x")) {
    const dcOdds = dutchOdds(h2hHome.odds, h2hDraw.odds);
    if (dcOdds >= 1.1) {
      merged.push({
        selectionId: `${match.id}:double_chance:1x`,
        matchId: match.id,
        marketType: "double_chance",
        category: "principal",
        label: `Doble Op. 1X (${match.homeTeam} o Empate)`,
        shortLabel: "1X",
        side: "1x",
        odds: dcOdds,
        bookmaker: h2hHome.bookmaker,
        oddsSource: h2hHome.oddsSource ?? defaultSource,
        bookmakerLabel: h2hHome.bookmakerLabel ?? defaultBookLabel,
      });
    }
  }

  if (h2hDraw && h2hAway && !hasMarketSide("double_chance", "x2")) {
    const dcOdds = dutchOdds(h2hDraw.odds, h2hAway.odds);
    if (dcOdds >= 1.1) {
      merged.push({
        selectionId: `${match.id}:double_chance:x2`,
        matchId: match.id,
        marketType: "double_chance",
        category: "principal",
        label: `Doble Op. X2 (Empate o ${match.awayTeam})`,
        shortLabel: "X2",
        side: "x2",
        odds: dcOdds,
        bookmaker: h2hAway.bookmaker,
        oddsSource: h2hAway.oddsSource ?? defaultSource,
        bookmakerLabel: h2hAway.bookmakerLabel ?? defaultBookLabel,
      });
    }
  }

  if (h2hHome && h2hAway && !hasMarketSide("double_chance", "12")) {
    const dcOdds = dutchOdds(h2hHome.odds, h2hAway.odds);
    if (dcOdds >= 1.12) {
      merged.push({
        selectionId: `${match.id}:double_chance:12`,
        matchId: match.id,
        marketType: "double_chance",
        category: "principal",
        label: "Doble Op. 12 (Sin Empate)",
        shortLabel: "12",
        side: "12",
        odds: dcOdds,
        bookmaker: h2hHome.bookmaker,
        oddsSource: h2hHome.oddsSource ?? defaultSource,
        bookmakerLabel: h2hHome.bookmakerLabel ?? defaultBookLabel,
      });
    }
  }

  // Helper to compute exact goal totals prob from Poisson matrix
  const probGoalsOver = (line: number) => {
    let p = 0;
    for (let h = 0; h < footballModel.matrix.length; h++) {
      for (let a = 0; a < footballModel.matrix[h].length; a++) {
        if (h + a > line) p += footballModel.matrix[h][a];
      }
    }
    return clampProb(p);
  };

  // 2. Goals lines (+1.5, -3.5) and BTTS (Sí/No) when not already returned by API
  const addSpecialIfMissing = (
    selectionId: string,
    marketType: BetanoOutcome["marketType"],
    category: BetanoOutcome["category"],
    side: BetanoOutcome["side"],
    label: string,
    shortLabel: string,
    prob: number,
    statProjection: string,
    point?: number
  ) => {
    if (existingIds.has(selectionId) || hasMarketSide(marketType, side, point)) return;
    const minOdds = computeMinProfitableOdds(prob, 1.04);
    merged.push({
      selectionId,
      matchId: match.id,
      marketType,
      category,
      label,
      shortLabel,
      side,
      point,
      odds: minOdds,
      bookmaker: "betano_verify",
      oddsSource: "reference",
      bookmakerLabel: "Verificar en Betano",
      isSpecialEstimate: true,
      minProfitableOdds: minOdds,
      statProjection,
    });
    existingIds.add(selectionId);
  };

  const totalXgText = `Proy. ${(footballModel.homeLambda + footballModel.awayLambda).toFixed(2)} goles`;

  addSpecialIfMissing(
    `${match.id}:totals:over:1.5`,
    "totals",
    "goals_btts",
    "over",
    "Más de 1.5 goles",
    "Over 1.5",
    probGoalsOver(1.5),
    totalXgText,
    1.5
  );

  addSpecialIfMissing(
    `${match.id}:totals:under:3.5`,
    "totals",
    "goals_btts",
    "under",
    "Menos de 3.5 goles",
    "Under 3.5",
    clampProb(1 - probGoalsOver(3.5)),
    totalXgText,
    3.5
  );

  addSpecialIfMissing(
    `${match.id}:btts:yes`,
    "btts",
    "goals_btts",
    "yes",
    "Ambos Anotan — Sí",
    "BTTS Sí",
    footballModel.pBttsYes,
    `xG ${footballModel.homeLambda.toFixed(1)} vs ${footballModel.awayLambda.toFixed(1)}`
  );

  addSpecialIfMissing(
    `${match.id}:btts:no`,
    "btts",
    "goals_btts",
    "no",
    "Ambos Anotan — No",
    "BTTS No",
    clampProb(1 - footballModel.pBttsYes),
    `xG ${footballModel.homeLambda.toFixed(1)} vs ${footballModel.awayLambda.toFixed(1)}`
  );

  // 3. Special Statistical Markets: Corners (+8.5, +9.5), Cards (+3.5, +4.5), Shots on Target (+7.5/+8.5 & Favorite)
  const cornersText = `Proy. ${footballModel.expectedCorners.toFixed(1)} córners`;
  addSpecialIfMissing(
    `${match.id}:corners:over:8.5`,
    "corners",
    "specials",
    "over",
    "Más de 8.5 córners",
    "Córners +8.5",
    poissonOver(8.5, footballModel.expectedCorners),
    cornersText,
    8.5
  );
  addSpecialIfMissing(
    `${match.id}:corners:over:9.5`,
    "corners",
    "specials",
    "over",
    "Más de 9.5 córners",
    "Córners +9.5",
    poissonOver(9.5, footballModel.expectedCorners),
    cornersText,
    9.5
  );

  const cardsText = `Proy. ${footballModel.expectedCards.toFixed(1)} tarjetas`;
  addSpecialIfMissing(
    `${match.id}:cards:over:3.5`,
    "cards",
    "specials",
    "over",
    "Más de 3.5 tarjetas",
    "Tarjetas +3.5",
    poissonOver(3.5, footballModel.expectedCards),
    cardsText,
    3.5
  );
  addSpecialIfMissing(
    `${match.id}:cards:over:4.5`,
    "cards",
    "specials",
    "over",
    "Más de 4.5 tarjetas",
    "Tarjetas +4.5",
    poissonOver(4.5, footballModel.expectedCards),
    cardsText,
    4.5
  );

  const sotText = `Proy. ${footballModel.expectedTotalSot.toFixed(1)} remates al arco`;
  addSpecialIfMissing(
    `${match.id}:shots_on_target:over:7.5`,
    "shots_on_target",
    "specials",
    "over",
    "Más de 7.5 remates al arco",
    "Remates +7.5",
    poissonOver(7.5, footballModel.expectedTotalSot),
    sotText,
    7.5
  );
  addSpecialIfMissing(
    `${match.id}:shots_on_target:over:8.5`,
    "shots_on_target",
    "specials",
    "over",
    "Más de 8.5 remates al arco",
    "Remates +8.5",
    poissonOver(8.5, footballModel.expectedTotalSot),
    sotText,
    8.5
  );

  // Favorite team Shots on Target if clear favorite
  if (footballModel.pHome >= 0.52) {
    addSpecialIfMissing(
      `${match.id}:shots_on_target:home:4.5`,
      "shots_on_target",
      "specials",
      "home",
      `${match.homeTeam} +4.5 remates al arco`,
      `${match.homeTeam.slice(0, 8)} +4.5 SoT`,
      poissonOver(4.5, footballModel.expectedHomeSot),
      `Proy. ${footballModel.expectedHomeSot.toFixed(1)} remates al arco (${match.homeTeam})`,
      4.5
    );
  } else if (footballModel.pAway >= 0.52) {
    addSpecialIfMissing(
      `${match.id}:shots_on_target:away:4.5`,
      "shots_on_target",
      "specials",
      "away",
      `${match.awayTeam} +4.5 remates al arco`,
      `${match.awayTeam.slice(0, 8)} +4.5 SoT`,
      poissonOver(4.5, footballModel.expectedAwaySot),
      `Proy. ${footballModel.expectedAwaySot.toFixed(1)} remates al arco (${match.awayTeam})`,
      4.5
    );
  }

  return merged;
}

function estimateOutcomeProbability(
  match: MatchItem,
  outcome: BetanoOutcome,
  footballModel: FootballModelOutput | null,
  basketballModel: BasketballModelOutput | null,
  noVigMap: Map<string, { prob: number; overroundPct: number }>
): { prob: number; reasoning: string; isNoVigOnly: boolean } {
  const noVig = noVigMap.get(outcome.selectionId);

  if (match.sport === "football" && footballModel) {
    const {
      homeLambda,
      awayLambda,
      pHome,
      pDraw,
      pAway,
      pBttsYes,
      expectedCorners,
      expectedCards,
      expectedTotalSot,
      expectedHomeSot,
      expectedAwaySot,
      matrix,
    } = footballModel;

    // For base 1X2 on no_vig_market fixtures, trust no-vig directly
    if (match.statsSource === "no_vig_market" && outcome.marketType === "h2h" && noVig) {
      return {
        prob: noVig.prob,
        reasoning: `Prob. sin margen (no-vig) · Overround ${noVig.overroundPct.toFixed(1)}% · ${outcome.bookmakerLabel || "Mercado"}`,
        isNoVigOnly: true,
      };
    }

    if (outcome.marketType === "h2h") {
      if (outcome.side === "home") {
        return {
          prob: clampProb(pHome),
          reasoning: `xG proyectado ${homeLambda.toFixed(2)} vs ${awayLambda.toFixed(2)} · Local ${Math.round(match.stats.home.venueWinRate * 100)}% victorias`,
          isNoVigOnly: false,
        };
      }
      if (outcome.side === "away") {
        return {
          prob: clampProb(pAway),
          reasoning: `Visitante promedia ${match.stats.away.avgScored.toFixed(1)} goles · xG ${awayLambda.toFixed(2)}`,
          isNoVigOnly: false,
        };
      }
      return {
        prob: clampProb(pDraw),
        reasoning: `Balance parejo (xG ${homeLambda.toFixed(2)}-${awayLambda.toFixed(2)})`,
        isNoVigOnly: false,
      };
    }

    if (outcome.marketType === "double_chance") {
      if (outcome.side === "1x") {
        return {
          prob: clampProb(pHome + pDraw),
          reasoning: `Cubre victoria local o empate (xG ${homeLambda.toFixed(2)} vs ${awayLambda.toFixed(2)})`,
          isNoVigOnly: match.statsSource === "no_vig_market",
        };
      }
      if (outcome.side === "x2") {
        return {
          prob: clampProb(pDraw + pAway),
          reasoning: `Cubre empate o victoria visitante (xG ${awayLambda.toFixed(2)})`,
          isNoVigOnly: match.statsSource === "no_vig_market",
        };
      }
      return {
        prob: clampProb(pHome + pAway),
        reasoning: `Sin empate (probabilidad de empate ${Math.round(pDraw * 100)}%)`,
        isNoVigOnly: match.statsSource === "no_vig_market",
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
        reasoning: `Goles esperados combinados: ${(homeLambda + awayLambda).toFixed(2)} frente a línea ${line}`,
        isNoVigOnly: outcome.isSpecialEstimate ? true : false,
      };
    }

    if (outcome.marketType === "btts") {
      const prob = outcome.side === "yes" ? pBttsYes : clampProb(1 - pBttsYes);
      return {
        prob,
        reasoning: `Modelo Poisson BTTS · xG Local ${homeLambda.toFixed(2)} / Visita ${awayLambda.toFixed(2)}`,
        isNoVigOnly: outcome.isSpecialEstimate ? true : false,
      };
    }

    if (outcome.marketType === "corners") {
      const line = outcome.point ?? 8.5;
      const pOver = poissonOver(line, expectedCorners);
      const prob = outcome.side === "over" ? pOver : clampProb(1 - pOver);
      return {
        prob,
        reasoning: `Proyección Poisson: ${expectedCorners.toFixed(1)} córners totales frente a línea ${line}`,
        isNoVigOnly: outcome.isSpecialEstimate ? true : false,
      };
    }

    if (outcome.marketType === "cards") {
      const line = outcome.point ?? 3.5;
      const pOver = poissonOver(line, expectedCards);
      const prob = outcome.side === "over" ? pOver : clampProb(1 - pOver);
      return {
        prob,
        reasoning: `Proyección intensidad/disciplina: ${expectedCards.toFixed(1)} tarjetas frente a línea ${line}`,
        isNoVigOnly: outcome.isSpecialEstimate ? true : false,
      };
    }

    if (outcome.marketType === "shots_on_target") {
      const line = outcome.point ?? 7.5;
      const lambda =
        outcome.side === "home"
          ? expectedHomeSot
          : outcome.side === "away"
            ? expectedAwaySot
            : expectedTotalSot;
      const pOver = poissonOver(line, lambda);
      const prob = outcome.side === "under" ? clampProb(1 - pOver) : pOver;
      return {
        prob,
        reasoning: `Proyección estadística: ${lambda.toFixed(1)} remates al arco frente a línea ${line}`,
        isNoVigOnly: true,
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

  if (match.sport === "basketball") {
    if (match.statsSource === "no_vig_market" && noVig) {
      return {
        prob: noVig.prob,
        reasoning: `NBA no-vig · Overround ${noVig.overroundPct.toFixed(1)}% · ${outcome.bookmakerLabel || "Mercado"}`,
        isNoVigOnly: true,
      };
    }

    if (basketballModel) {
      const { expectedMargin, expectedTotal, pHome, pAway } = basketballModel;
      const marginSigma = 11.6;
      const totalSigma = 16.2;

      if (outcome.marketType === "h2h") {
        if (outcome.side === "home") {
          return {
            prob: clampProb(pHome),
            reasoning: `Margen NBA proyectado ${expectedMargin >= 0 ? "+" : ""}${expectedMargin.toFixed(1)} pts · Local ${Math.round(match.stats.home.venueWinRate * 100)}%`,
            isNoVigOnly: false,
          };
        }
        return {
          prob: clampProb(pAway),
          reasoning: `Visitante promedia ${match.stats.away.avgScored.toFixed(1)} pts/pj · Margen ${(-expectedMargin).toFixed(1)} pts`,
          isNoVigOnly: false,
        };
      }

      if (outcome.marketType === "totals") {
        const line = outcome.point ?? 224.5;
        const pOver = clampProb(1 - normalCdf((line - expectedTotal) / totalSigma));
        const prob = outcome.side === "over" ? pOver : clampProb(1 - pOver);
        return {
          prob,
          reasoning: `Ritmo proyectado ${expectedTotal.toFixed(1)} pts totales vs línea ${line}`,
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
 * Evaluates a match against real odds + API-Football extraOdds + expanded football specials,
 * applying any user-entered Betano custom odds overrides cleanly.
 */
export function evaluateMatchMarkets(
  match: MatchItem,
  oddsEntry?: BetanoOddsEntry,
  todayKeyLima?: string,
  timeZone: string = DEFAULT_TIMEZONE,
  customOddsOverrides: Record<string, number> = {}
): MatchWithAnalysis {
  const dayLabel =
    match.dayLabel ??
    (todayKeyLima ? getPeruDayLabel(match.commenceTime, todayKeyLima, timeZone) : "Hoy");

  // Merge base oddsEntry outcomes with API-Football extraOdds (BTTS, DC, Corners, Cards)
  const rawCombined: BetanoOutcome[] = [];
  const seenKeys = new Set<string>();

  const addOutcome = (o: BetanoOutcome) => {
    const normalizedSelId = `${match.id}:${o.marketType}:${o.side}:${o.point ?? "main"}`;
    if (seenKeys.has(normalizedSelId)) return;
    seenKeys.add(normalizedSelId);
    rawCombined.push({ ...o, matchId: match.id, selectionId: normalizedSelId });
  };

  if (oddsEntry?.outcomes) {
    oddsEntry.outcomes.forEach(addOutcome);
  }
  if (match.extraOdds) {
    match.extraOdds.forEach(addOutcome);
  }

  if (rawCombined.length === 0) {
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

  const hasAnyBetano =
    oddsEntry?.oddsSource === "betano" ||
    oddsEntry?.availableOnBetano ||
    rawCombined.some((o) => o.oddsSource === "betano");

  const effectiveOddsSource: "betano" | "reference" = hasAnyBetano ? "betano" : "reference";
  const effectiveBookLabel =
    oddsEntry?.bookmakerLabel || (hasAnyBetano ? "Betano" : "Ref. Mercado");

  const noVigMap = computeNoVigProbMap(rawCombined);
  const footballModel =
    match.sport === "football" ? runFootballModel(match, noVigMap, rawCombined) : null;
  const basketballModel =
    match.sport === "basketball" && match.statsSource !== "no_vig_market"
      ? runBasketballModel(match)
      : null;

  // Expand football matches with Double Chance + Goals/BTTS + Corners/Cards/Shots on Target
  const expandedOutcomes =
    match.sport === "football" && footballModel
      ? expandFootballMarkets(
          match,
          rawCombined,
          footballModel,
          effectiveOddsSource,
          effectiveBookLabel
        )
      : rawCombined;

  const matchLabel = `${match.homeTeam} vs ${match.awayTeam}`;

  const evaluated: EvaluatedSelection[] = expandedOutcomes.map((outcome) => {
    const { prob: rawProb, reasoning, isNoVigOnly } = estimateOutcomeProbability(
      match,
      outcome,
      footballModel,
      basketballModel,
      noVigMap
    );

    const customOdd = customOddsOverrides[outcome.selectionId];
    const hasCustomOverride =
      typeof customOdd === "number" && Number.isFinite(customOdd) && customOdd > 1.02;

    const effectiveOdds = hasCustomOverride ? Number(customOdd.toFixed(2)) : outcome.odds;
    const isSpecialEstimate = Boolean(outcome.isSpecialEstimate && !hasCustomOverride);

    const impliedProb = 1 / effectiveOdds;
    const estimatedProb =
      isNoVigOnly || isSpecialEstimate
        ? clampProb(rawProb)
        : clampProb(rawProb * 0.82 + impliedProb * 0.18);

    const minProfitableOdds =
      outcome.minProfitableOdds ?? computeMinProfitableOdds(estimatedProb, 1.04);

    // If user hasn't entered real Betano odds on a projected special yet, reference edge against minProfitableOdds
    const edge = estimatedProb - impliedProb;
    const expectedValue = estimatedProb * effectiveOdds - 1;
    const isValueBet = !isSpecialEstimate && edge >= 0.015 && expectedValue >= 0.02;

    const selectionTag: EvaluatedSelection["selectionTag"] = isSpecialEstimate
      ? "special_verify"
      : isValueBet
        ? "value_ev"
        : estimatedProb >= 0.56
          ? "high_prob"
          : "standard";

    const confidenceScore = Math.round(
      Math.min(96, Math.max(30, estimatedProb * 88 + Math.max(0, edge) * 90))
    );

    const selOddsSource: "betano" | "reference" = hasCustomOverride
      ? "betano"
      : outcome.oddsSource ?? effectiveOddsSource;

    const selBookLabel = hasCustomOverride
      ? "Betano (Editada)"
      : outcome.bookmakerLabel || effectiveBookLabel;

    return {
      ...outcome,
      odds: effectiveOdds,
      category: outcome.category ?? getMarketCategory(outcome.marketType),
      oddsSource: selOddsSource,
      bookmakerLabel: selBookLabel,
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
      isSpecialEstimate,
      minProfitableOdds,
      hasCustomOddsOverride: hasCustomOverride,
    };
  });

  // Sort real-odds markets ahead of unverified estimates inside default listing, ordered by highest prob
  evaluated.sort((a, b) => {
    if (a.isSpecialEstimate !== b.isSpecialEstimate) {
      return a.isSpecialEstimate ? 1 : -1;
    }
    return b.estimatedProb - a.estimatedProb || b.expectedValue - a.expectedValue;
  });

  const valueBetCount = evaluated.filter((s) => s.isValueBet).length;
  const realSelections = evaluated.filter((s) => !s.isSpecialEstimate);
  const bestPool = realSelections.length > 0 ? realSelections : evaluated;

  const bestSelection =
    [...bestPool].sort((a, b) => {
      const scoreA = a.estimatedProb * 0.72 + Math.max(-0.08, a.expectedValue) * 1.25;
      const scoreB = b.estimatedProb * 0.72 + Math.max(-0.08, b.expectedValue) * 1.25;
      return scoreB - scoreA;
    })[0] ?? null;

  return {
    ...match,
    dayLabel,
    availableOnBetano: effectiveOddsSource === "betano",
    oddsSource: effectiveOddsSource,
    bookmakerLabel: effectiveBookLabel,
    hasOdds: evaluated.length > 0,
    oddsLastUpdated: oddsEntry?.lastUpdated ?? null,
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
    league:
      entry.league ??
      (sport === "basketball" ? "NBA" : sport === "football" ? "Fútbol Internacional" : "Otros Deportes"),
    leagueCountry:
      entry.leagueCountry ?? (sport === "basketball" ? "EE. UU." : "Internacional"),
    leaguePriority: entry.leaguePriority ?? (sport === "football" ? 3 : sport === "basketball" ? 10 : 20),
    homeTeam: entry.homeTeam,
    awayTeam: entry.awayTeam,
    commenceTime,
    status: new Date(commenceTime).getTime() <= Date.now() ? "live" : "scheduled",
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
 * Cross-matches fixtures from API-Football with The Odds API using flexible team matching,
 * synthesizes unmatched live Odds API events, expands football markets, and orders strictly:
 * 1. Football -> 2. NBA/Basketball -> 3. Other sports.
 */
export function analyzeMatchesWithOdds(
  matches: MatchItem[],
  oddsByMatch: Record<string, BetanoOddsEntry>,
  oddsEntries?: BetanoOddsEntry[],
  todayKeyLima?: string,
  timeZone: string = DEFAULT_TIMEZONE,
  customOddsOverrides: Record<string, number> = {}
): MatchWithAnalysis[] {
  const uniqueEntriesMap = new Map<string, BetanoOddsEntry>();
  const sourceList =
    oddsEntries && oddsEntries.length > 0 ? oddsEntries : Object.values(oddsByMatch);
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

    return evaluateMatchMarkets(
      match,
      oddsEntry,
      todayKeyLima,
      timeZone,
      customOddsOverrides
    );
  });

  const synthesizedFromOdds: MatchWithAnalysis[] = [];
  for (const entry of allOddsEntries) {
    if (matchedOddsIds.has(entry.matchId)) continue;
    if (!entry.outcomes || entry.outcomes.length === 0) continue;

    const alreadyExists = matches.some(
      (m) =>
        teamsMatchFlexibly(m.homeTeam, entry.homeTeam) &&
        teamsMatchFlexibly(m.awayTeam, entry.awayTeam)
    );
    if (alreadyExists) continue;

    const syntheticMatch = buildSynthesizedMatchFromOdds(entry, todayKeyLima, timeZone);
    synthesizedFromOdds.push(
      evaluateMatchMarkets(
        syntheticMatch,
        entry,
        todayKeyLima,
        timeZone,
        customOddsOverrides
      )
    );
  }

  const combined = [...analyzedFromMatches, ...synthesizedFromOdds];

  // Strict hierarchy: 1. Football -> 2. NBA/Basketball -> 3. Other, then hasOdds, then leaguePriority, then kickoff
  combined.sort((a, b) => {
    const sportDiff = getSportPriorityRank(a.sport) - getSportPriorityRank(b.sport);
    if (sportDiff !== 0) return sportDiff;

    const oddsRank = (m: MatchWithAnalysis) =>
      m.oddsSource === "betano" ? 0 : m.oddsSource === "reference" ? 1 : 2;
    const oDiff = oddsRank(a) - oddsRank(b);
    if (oDiff !== 0) return oDiff;

    const pDiff = (a.leaguePriority ?? 5) - (b.leaguePriority ?? 5);
    if (pDiff !== 0) return pDiff;

    return new Date(a.commenceTime).getTime() - new Date(b.commenceTime).getTime();
  });

  return combined;
}

export function getAllValueBets(
  analyzedMatches: MatchWithAnalysis[],
  includeReferenceOdds = true
): EvaluatedSelection[] {
  return analyzedMatches
    .filter(
      (m) =>
        m.sport !== "other" &&
        (includeReferenceOdds ? m.hasOdds : m.oddsSource === "betano")
    )
    .flatMap((m) => m.selections)
    .filter((s) => s.isValueBet)
    .sort((a, b) => {
      const sportBias =
        (a.sport === "football" ? 0.03 : 0) - (b.sport === "football" ? 0.03 : 0);
      return b.expectedValue - a.expectedValue - sportBias;
    });
}

export function getTopOpportunities(
  analyzedMatches: MatchWithAnalysis[],
  includeReferenceOdds = true,
  limit = 3
): { selections: EvaluatedSelection[]; isFallbackHighProb: boolean } {
  const evPicks = getAllValueBets(analyzedMatches, includeReferenceOdds);
  if (evPicks.length > 0) {
    // Prefer varied markets across distinct matches
    const unique: EvaluatedSelection[] = [];
    const usedMatches = new Set<string>();
    for (const pick of evPicks) {
      if (unique.length >= limit) break;
      if (usedMatches.has(pick.matchId)) continue;
      unique.push(pick);
      usedMatches.add(pick.matchId);
    }
    return { selections: unique, isFallbackHighProb: false };
  }

  const allPicks = analyzedMatches
    .filter(
      (m) =>
        m.sport !== "other" &&
        (includeReferenceOdds ? m.hasOdds : m.oddsSource === "betano")
    )
    .flatMap((m) => m.selections)
    .filter((s) => !s.isSpecialEstimate && s.odds >= 1.15 && s.odds <= 2.4)
    .sort((a, b) => {
      const sportBonusA = a.sport === "football" ? 0.04 : 0;
      const sportBonusB = b.sport === "football" ? 0.04 : 0;
      return (
        b.estimatedProb * 0.75 +
        b.expectedValue * 0.8 +
        sportBonusB -
        (a.estimatedProb * 0.75 + a.expectedValue * 0.8 + sportBonusA)
      );
    });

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
  if (sport === "football") return "Fútbol (Prioridad 1)";
  if (sport === "basketball") return "NBA / Baloncesto (Prioridad 2)";
  return "Otros Deportes";
}
