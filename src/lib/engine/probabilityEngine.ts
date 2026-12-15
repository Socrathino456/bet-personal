import {
  DEFAULT_TIMEZONE,
  fixturesMatchFlexibly,
  getMarketCategory,
  getPeruDayLabel,
  getSportPriorityRank,
  isMatchUpcomingPreMatch,
  normalizeTeamName,
} from "@/lib/formatters";
import type {
  BetanoOddsEntry,
  BetanoOutcome,
  EvaluatedSelection,
  MatchAnalyzeApiResponse,
  MatchItem,
  MatchWithAnalysis,
  OddsMovement,
  OnDemandPrediction,
  SportType,
  TeamRecentStats,
  ValueVerdict,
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

function poissonPmf(k: number, lambda: number): number {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let logFact = 0;
  for (let i = 2; i <= k; i++) logFact += Math.log(i);
  return Math.exp(k * Math.log(lambda) - lambda - logFact);
}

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

function computeValueVerdict(expectedValue: number, edge: number): ValueVerdict {
  if (expectedValue >= 0.02 && edge >= 0.015) return "value_bet";
  if (expectedValue >= -0.04) return "fair";
  return "no_value";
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
  baseOutcomes: BetanoOutcome[],
  prediction?: OnDemandPrediction | null
): FootballModelOutput {
  let homeLambda: number;
  let awayLambda: number;

  if (prediction && prediction.percentHome + prediction.percentDraw + prediction.percentAway > 0.5) {
    // Calibrate expected goals using API-Football /predictions real team averages & win percentages
    const predTotalGoals =
      prediction.homeAvgScored && prediction.awayAvgScored
        ? Math.min(
            3.8,
            Math.max(
              1.75,
              ((prediction.homeAvgScored + (prediction.awayAvgConceded ?? 1.25)) / 2 +
                (prediction.awayAvgScored + (prediction.homeAvgConceded ?? 1.25)) / 2)
            )
          )
        : 2.65;

    const homeShare = Math.min(
      0.78,
      Math.max(0.22, prediction.percentHome + 0.5 * prediction.percentDraw)
    );
    homeLambda = Math.max(0.45, predTotalGoals * homeShare);
    awayLambda = Math.max(0.38, predTotalGoals * (1 - homeShare));
  } else if (match.statsSource === "no_vig_market" && baseOutcomes.length > 0) {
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

  const built = buildGoalMatrix(homeLambda, awayLambda);
  // If API-Football /predictions supplied explicit 1X2 percentages, blend them cleanly (65% API prediction / 35% Poisson)
  let pHome = built.pHome;
  let pDraw = built.pDraw;
  let pAway = built.pAway;

  if (prediction && prediction.percentHome + prediction.percentDraw + prediction.percentAway > 0.5) {
    pHome = built.pHome * 0.35 + prediction.percentHome * 0.65;
    pDraw = built.pDraw * 0.35 + prediction.percentDraw * 0.65;
    pAway = built.pAway * 0.35 + prediction.percentAway * 0.65;
    const norm = pHome + pDraw + pAway;
    pHome /= norm;
    pDraw /= norm;
    pAway /= norm;
  }

  const totalLambda = homeLambda + awayLambda;
  const pBttsYes = clampProb((1 - Math.exp(-homeLambda)) * (1 - Math.exp(-awayLambda)));

  const { home, away } = match.stats;
  const dominance = Math.abs(pHome - pAway);

  const expectedCorners =
    home.avgCornersFor && away.avgCornersFor && home.avgCornersAgainst && away.avgCornersAgainst
      ? (home.avgCornersFor + away.avgCornersAgainst) / 2 +
        (away.avgCornersFor + home.avgCornersAgainst) / 2
      : Math.min(12.2, Math.max(7.6, 8.6 + (totalLambda - 2.4) * 0.85 + dominance * 1.65));

  const expectedCards =
    home.avgCards && away.avgCards
      ? home.avgCards + away.avgCards + (1 - dominance) * 0.45
      : Math.min(6.2, Math.max(3.3, 4.0 + (1 - dominance) * 0.95));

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
    matrix: built.matrix,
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
 * Generates complete analytical markets for ANY football match — even when no API odds
 * arrived yet — ensuring Principal (1X2 + Double Chance), Goals/BTTS, and Specials
 * (Corners, Cards, Shots on Target) are ALWAYS inspectable and calculable.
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

  const addProjectedIfMissing = (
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

  // 0. Ensure 1X2 ALWAYS exists even if the fixture came without automatic API odds
  const xgSummary = `xG ${footballModel.homeLambda.toFixed(2)} vs ${footballModel.awayLambda.toFixed(2)}`;
  addProjectedIfMissing(
    `${match.id}:h2h:home:main`,
    "h2h",
    "principal",
    "home",
    `${match.homeTeam} gana`,
    `1 · ${match.homeTeam.slice(0, 12)}`,
    footballModel.pHome,
    xgSummary
  );
  addProjectedIfMissing(
    `${match.id}:h2h:draw:main`,
    "h2h",
    "principal",
    "draw",
    "Empate",
    "X · Empate",
    footballModel.pDraw,
    xgSummary
  );
  addProjectedIfMissing(
    `${match.id}:h2h:away:main`,
    "h2h",
    "principal",
    "away",
    `${match.awayTeam} gana`,
    `2 · ${match.awayTeam.slice(0, 12)}`,
    footballModel.pAway,
    xgSummary
  );

  // 1. Double Chance (1X, X2, 12): use real Dutching from real 1X2 odds if available, else project
  const h2hHomeReal = realOutcomes.find((o) => o.marketType === "h2h" && o.side === "home");
  const h2hDrawReal = realOutcomes.find((o) => o.marketType === "h2h" && o.side === "draw");
  const h2hAwayReal = realOutcomes.find((o) => o.marketType === "h2h" && o.side === "away");
  const dutchOdds = (o1: number, o2: number) => Number((1 / (1 / o1 + 1 / o2)).toFixed(2));

  if (h2hHomeReal && h2hDrawReal && !hasMarketSide("double_chance", "1x")) {
    const dcOdds = dutchOdds(h2hHomeReal.odds, h2hDrawReal.odds);
    if (dcOdds >= 1.1) {
      merged.push({
        selectionId: `${match.id}:double_chance:1x:main`,
        matchId: match.id,
        marketType: "double_chance",
        category: "principal",
        label: `Doble Op. 1X (${match.homeTeam} o Empate)`,
        shortLabel: "1X",
        side: "1x",
        odds: dcOdds,
        bookmaker: h2hHomeReal.bookmaker,
        oddsSource: h2hHomeReal.oddsSource ?? defaultSource,
        bookmakerLabel: h2hHomeReal.bookmakerLabel ?? defaultBookLabel,
      });
      existingIds.add(`${match.id}:double_chance:1x:main`);
    }
  } else {
    addProjectedIfMissing(
      `${match.id}:double_chance:1x:main`,
      "double_chance",
      "principal",
      "1x",
      `Doble Op. 1X (${match.homeTeam} o Empate)`,
      "1X",
      clampProb(footballModel.pHome + footballModel.pDraw),
      xgSummary
    );
  }

  if (h2hDrawReal && h2hAwayReal && !hasMarketSide("double_chance", "x2")) {
    const dcOdds = dutchOdds(h2hDrawReal.odds, h2hAwayReal.odds);
    if (dcOdds >= 1.1) {
      merged.push({
        selectionId: `${match.id}:double_chance:x2:main`,
        matchId: match.id,
        marketType: "double_chance",
        category: "principal",
        label: `Doble Op. X2 (Empate o ${match.awayTeam})`,
        shortLabel: "X2",
        side: "x2",
        odds: dcOdds,
        bookmaker: h2hAwayReal.bookmaker,
        oddsSource: h2hAwayReal.oddsSource ?? defaultSource,
        bookmakerLabel: h2hAwayReal.bookmakerLabel ?? defaultBookLabel,
      });
      existingIds.add(`${match.id}:double_chance:x2:main`);
    }
  } else {
    addProjectedIfMissing(
      `${match.id}:double_chance:x2:main`,
      "double_chance",
      "principal",
      "x2",
      `Doble Op. X2 (Empate o ${match.awayTeam})`,
      "X2",
      clampProb(footballModel.pDraw + footballModel.pAway),
      xgSummary
    );
  }

  if (h2hHomeReal && h2hAwayReal && !hasMarketSide("double_chance", "12")) {
    const dcOdds = dutchOdds(h2hHomeReal.odds, h2hAwayReal.odds);
    if (dcOdds >= 1.12) {
      merged.push({
        selectionId: `${match.id}:double_chance:12:main`,
        matchId: match.id,
        marketType: "double_chance",
        category: "principal",
        label: "Doble Op. 12 (Sin Empate)",
        shortLabel: "12",
        side: "12",
        odds: dcOdds,
        bookmaker: h2hHomeReal.bookmaker,
        oddsSource: h2hHomeReal.oddsSource ?? defaultSource,
        bookmakerLabel: h2hHomeReal.bookmakerLabel ?? defaultBookLabel,
      });
      existingIds.add(`${match.id}:double_chance:12:main`);
    }
  } else {
    addProjectedIfMissing(
      `${match.id}:double_chance:12:main`,
      "double_chance",
      "principal",
      "12",
      "Doble Op. 12 (Sin Empate)",
      "12",
      clampProb(footballModel.pHome + footballModel.pAway),
      xgSummary
    );
  }

  const probGoalsOver = (line: number) => {
    let p = 0;
    for (let h = 0; h < footballModel.matrix.length; h++) {
      for (let a = 0; a < footballModel.matrix[h].length; a++) {
        if (h + a > line) p += footballModel.matrix[h][a];
      }
    }
    return clampProb(p);
  };

  // 2. Goals (+1.5, +2.5, -2.5, -3.5) and BTTS (Sí/No)
  const totalXgText = `Proy. ${(footballModel.homeLambda + footballModel.awayLambda).toFixed(2)} goles`;

  addProjectedIfMissing(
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
  addProjectedIfMissing(
    `${match.id}:totals:over:2.5`,
    "totals",
    "goals_btts",
    "over",
    "Más de 2.5 goles",
    "Over 2.5",
    probGoalsOver(2.5),
    totalXgText,
    2.5
  );
  addProjectedIfMissing(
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
  addProjectedIfMissing(
    `${match.id}:btts:yes:main`,
    "btts",
    "goals_btts",
    "yes",
    "Ambos Anotan — Sí",
    "BTTS Sí",
    footballModel.pBttsYes,
    xgSummary
  );
  addProjectedIfMissing(
    `${match.id}:btts:no:main`,
    "btts",
    "goals_btts",
    "no",
    "Ambos Anotan — No",
    "BTTS No",
    clampProb(1 - footballModel.pBttsYes),
    xgSummary
  );

  // 3. Specials: Corners, Cards, Shots on Target
  const cornersText = `Proy. ${footballModel.expectedCorners.toFixed(1)} córners`;
  addProjectedIfMissing(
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
  addProjectedIfMissing(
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
  addProjectedIfMissing(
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
  addProjectedIfMissing(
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
  addProjectedIfMissing(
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
  addProjectedIfMissing(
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

  if (footballModel.pHome >= 0.52) {
    addProjectedIfMissing(
      `${match.id}:shots_on_target:home:4.5`,
      "shots_on_target",
      "specials",
      "home",
      `${match.homeTeam} +4.5 remates al arco`,
      `${match.homeTeam.slice(0, 8)} +4.5 SoT`,
      poissonOver(4.5, footballModel.expectedHomeSot),
      `Proy. ${footballModel.expectedHomeSot.toFixed(1)} remates (${match.homeTeam})`,
      4.5
    );
  } else if (footballModel.pAway >= 0.52) {
    addProjectedIfMissing(
      `${match.id}:shots_on_target:away:4.5`,
      "shots_on_target",
      "specials",
      "away",
      `${match.awayTeam} +4.5 remates al arco`,
      `${match.awayTeam.slice(0, 8)} +4.5 SoT`,
      poissonOver(4.5, footballModel.expectedAwaySot),
      `Proy. ${footballModel.expectedAwaySot.toFixed(1)} remates (${match.awayTeam})`,
      4.5
    );
  }

  return merged;
}

/**
 * Ensures basketball / other sports without live odds also expose editable base markets.
 */
function expandNonFootballFallbackMarkets(
  match: MatchItem,
  realOutcomes: BetanoOutcome[],
  basketballModel: BasketballModelOutput | null
): BetanoOutcome[] {
  if (realOutcomes.length > 0) return realOutcomes;
  const pHome = basketballModel ? basketballModel.pHome : 0.54;
  const pAway = clampProb(1 - pHome);
  const totalPts = basketballModel ? Math.round(basketballModel.expectedTotal) + 0.5 : 222.5;

  const outcomes: BetanoOutcome[] = [
    {
      selectionId: `${match.id}:h2h:home:main`,
      matchId: match.id,
      marketType: "h2h",
      category: "principal",
      label: `${match.homeTeam} ML`,
      shortLabel: `1 · ${match.homeTeam.slice(0, 12)}`,
      side: "home",
      odds: computeMinProfitableOdds(pHome, 1.04),
      bookmaker: "betano_verify",
      oddsSource: "reference",
      bookmakerLabel: "Verificar en Betano",
      isSpecialEstimate: true,
      minProfitableOdds: computeMinProfitableOdds(pHome, 1.04),
      statProjection: `Prob. estimada ${Math.round(pHome * 100)}%`,
    },
    {
      selectionId: `${match.id}:h2h:away:main`,
      matchId: match.id,
      marketType: "h2h",
      category: "principal",
      label: `${match.awayTeam} ML`,
      shortLabel: `2 · ${match.awayTeam.slice(0, 12)}`,
      side: "away",
      odds: computeMinProfitableOdds(pAway, 1.04),
      bookmaker: "betano_verify",
      oddsSource: "reference",
      bookmakerLabel: "Verificar en Betano",
      isSpecialEstimate: true,
      minProfitableOdds: computeMinProfitableOdds(pAway, 1.04),
      statProjection: `Prob. estimada ${Math.round(pAway * 100)}%`,
    },
  ];

  if (match.sport === "basketball") {
    outcomes.push(
      {
        selectionId: `${match.id}:totals:over:${totalPts}`,
        matchId: match.id,
        marketType: "totals",
        category: "goals_btts",
        label: `Más de ${totalPts} pts`,
        shortLabel: `Over ${totalPts}`,
        side: "over",
        point: totalPts,
        odds: 1.92,
        bookmaker: "betano_verify",
        oddsSource: "reference",
        bookmakerLabel: "Verificar en Betano",
        isSpecialEstimate: true,
        minProfitableOdds: 1.96,
        statProjection: `Ritmo proy. ${totalPts} pts`,
      },
      {
        selectionId: `${match.id}:totals:under:${totalPts}`,
        matchId: match.id,
        marketType: "totals",
        category: "goals_btts",
        label: `Menos de ${totalPts} pts`,
        shortLabel: `Under ${totalPts}`,
        side: "under",
        point: totalPts,
        odds: 1.92,
        bookmaker: "betano_verify",
        oddsSource: "reference",
        bookmakerLabel: "Verificar en Betano",
        isSpecialEstimate: true,
        minProfitableOdds: 1.96,
        statProjection: `Ritmo proy. ${totalPts} pts`,
      }
    );
  }

  return outcomes;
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
          reasoning: `xG proyectado ${homeLambda.toFixed(2)} vs ${awayLambda.toFixed(2)}`,
          isNoVigOnly: Boolean(outcome.isSpecialEstimate),
        };
      }
      if (outcome.side === "away") {
        return {
          prob: clampProb(pAway),
          reasoning: `xG visitante ${awayLambda.toFixed(2)} vs local ${homeLambda.toFixed(2)}`,
          isNoVigOnly: Boolean(outcome.isSpecialEstimate),
        };
      }
      return {
        prob: clampProb(pDraw),
        reasoning: `Balance parejo (xG ${homeLambda.toFixed(2)}-${awayLambda.toFixed(2)})`,
        isNoVigOnly: Boolean(outcome.isSpecialEstimate),
      };
    }

    if (outcome.marketType === "double_chance") {
      if (outcome.side === "1x") {
        return {
          prob: clampProb(pHome + pDraw),
          reasoning: `Cubre victoria local o empate (xG ${homeLambda.toFixed(2)} vs ${awayLambda.toFixed(2)})`,
          isNoVigOnly: Boolean(outcome.isSpecialEstimate || match.statsSource === "no_vig_market"),
        };
      }
      if (outcome.side === "x2") {
        return {
          prob: clampProb(pDraw + pAway),
          reasoning: `Cubre empate o victoria visitante (xG ${awayLambda.toFixed(2)})`,
          isNoVigOnly: Boolean(outcome.isSpecialEstimate || match.statsSource === "no_vig_market"),
        };
      }
      return {
        prob: clampProb(pHome + pAway),
        reasoning: `Sin empate (probabilidad de empate ${Math.round(pDraw * 100)}%)`,
        isNoVigOnly: Boolean(outcome.isSpecialEstimate || match.statsSource === "no_vig_market"),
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
        isNoVigOnly: Boolean(outcome.isSpecialEstimate),
      };
    }

    if (outcome.marketType === "btts") {
      const prob = outcome.side === "yes" ? pBttsYes : clampProb(1 - pBttsYes);
      return {
        prob,
        reasoning: `Modelo Poisson BTTS · xG Local ${homeLambda.toFixed(2)} / Visita ${awayLambda.toFixed(2)}`,
        isNoVigOnly: Boolean(outcome.isSpecialEstimate),
      };
    }

    if (outcome.marketType === "corners") {
      const line = outcome.point ?? 8.5;
      const pOver = poissonOver(line, expectedCorners);
      const prob = outcome.side === "over" ? pOver : clampProb(1 - pOver);
      return {
        prob,
        reasoning: `Proyección Poisson: ${expectedCorners.toFixed(1)} córners totales frente a línea ${line}`,
        isNoVigOnly: Boolean(outcome.isSpecialEstimate),
      };
    }

    if (outcome.marketType === "cards") {
      const line = outcome.point ?? 3.5;
      const pOver = poissonOver(line, expectedCards);
      const prob = outcome.side === "over" ? pOver : clampProb(1 - pOver);
      return {
        prob,
        reasoning: `Proyección disciplina: ${expectedCards.toFixed(1)} tarjetas frente a línea ${line}`,
        isNoVigOnly: Boolean(outcome.isSpecialEstimate),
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
            reasoning: `Margen NBA proyectado ${expectedMargin >= 0 ? "+" : ""}${expectedMargin.toFixed(1)} pts`,
            isNoVigOnly: Boolean(outcome.isSpecialEstimate),
          };
        }
        return {
          prob: clampProb(pAway),
          reasoning: `Visitante promedia ${match.stats.away.avgScored.toFixed(1)} pts/pj`,
          isNoVigOnly: Boolean(outcome.isSpecialEstimate),
        };
      }

      if (outcome.marketType === "totals") {
        const line = outcome.point ?? 224.5;
        const pOver = clampProb(1 - normalCdf((line - expectedTotal) / totalSigma));
        const prob = outcome.side === "over" ? pOver : clampProb(1 - pOver);
        return {
          prob,
          reasoning: `Ritmo proyectado ${expectedTotal.toFixed(1)} pts totales vs línea ${line}`,
          isNoVigOnly: Boolean(outcome.isSpecialEstimate),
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
 * Evaluates ANY match — ALWAYS producing analyzable, calculable markets even when
 * no automatic API odds arrived yet. Incorporates on-demand API-Football odds/predictions
 * and user-entered Betano custom odds live.
 */
export function evaluateMatchMarkets(
  match: MatchItem,
  oddsEntry?: BetanoOddsEntry,
  todayKeyLima?: string,
  timeZone: string = DEFAULT_TIMEZONE,
  customOddsOverrides: Record<string, number> = {},
  onDemandAnalysis?: MatchAnalyzeApiResponse,
  oddsMovements: Record<string, OddsMovement> = {},
  nowMs?: number
): MatchWithAnalysis {
  const effectiveNowMs = nowMs ?? Date.now();
  const isPreMatch = isMatchUpcomingPreMatch(match, effectiveNowMs);
  const dayLabel =
    match.dayLabel ??
    (todayKeyLima ? getPeruDayLabel(match.commenceTime, todayKeyLima, timeZone) : "Hoy");

  // Merge base oddsEntry + on-demand API-Football odds + match.extraOdds (deduplicated)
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
  if (onDemandAnalysis?.oddsEntry?.outcomes) {
    onDemandAnalysis.oddsEntry.outcomes.forEach(addOutcome);
  }
  if (match.extraOdds) {
    match.extraOdds.forEach(addOutcome);
  }

  const hasCustomOverrideForMatch = Object.keys(customOddsOverrides).some((id) =>
    id.startsWith(`${match.id}:`)
  );
  const hasRealApiOdds = rawCombined.length > 0;

  const hasAnyBetano =
    hasCustomOverrideForMatch ||
    oddsEntry?.oddsSource === "betano" ||
    oddsEntry?.availableOnBetano ||
    onDemandAnalysis?.oddsEntry?.availableOnBetano ||
    rawCombined.some((o) => o.oddsSource === "betano");

  const effectiveOddsSource: "betano" | "reference" | "none" = hasAnyBetano
    ? "betano"
    : hasRealApiOdds
      ? "reference"
      : "none";

  const effectiveBookLabel = hasCustomOverrideForMatch && !hasRealApiOdds
    ? "Betano (Manual)"
    : oddsEntry?.bookmakerLabel ||
      onDemandAnalysis?.oddsEntry?.bookmakerLabel ||
      (hasAnyBetano ? "Betano" : hasRealApiOdds ? "Ref. Mercado" : "Cuota Manual Betano");

  const noVigMap = computeNoVigProbMap(rawCombined);
  const footballModel =
    match.sport === "football"
      ? runFootballModel(match, noVigMap, rawCombined, onDemandAnalysis?.prediction)
      : null;
  const basketballModel =
    match.sport === "basketball" && match.statsSource !== "no_vig_market"
      ? runBasketballModel(match)
      : null;

  const defaultOutcomeSource: "betano" | "reference" =
    effectiveOddsSource === "betano" ? "betano" : "reference";

  const expandedOutcomes =
    match.sport === "football" && footballModel
      ? expandFootballMarkets(
          match,
          rawCombined,
          footballModel,
          defaultOutcomeSource,
          effectiveBookLabel
        )
      : expandNonFootballFallbackMarkets(match, rawCombined, basketballModel);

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
      isNoVigOnly || isSpecialEstimate || hasCustomOverride
        ? clampProb(rawProb)
        : clampProb(rawProb * 0.82 + impliedProb * 0.18);

    const minProfitableOdds =
      outcome.minProfitableOdds ?? computeMinProfitableOdds(estimatedProb, 1.04);

    const edge = estimatedProb - impliedProb;
    const expectedValue = estimatedProb * effectiveOdds - 1;
    const valueVerdict = computeValueVerdict(expectedValue, edge);
    const isValueBet = !isSpecialEstimate && valueVerdict === "value_bet";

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
      : outcome.oddsSource ?? defaultOutcomeSource;

    const selBookLabel = hasCustomOverride
      ? "Betano (Manual)"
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
      valueVerdict,
      selectionTag,
      confidenceScore,
      reasoning,
      isSpecialEstimate,
      minProfitableOdds,
      hasCustomOddsOverride: hasCustomOverride,
      oddsMovement:
        !hasCustomOverride && !isSpecialEstimate
          ? oddsMovements[outcome.selectionId]
          : undefined,
    };
  });

  evaluated.sort((a, b) => {
    if (a.isSpecialEstimate !== b.isSpecialEstimate) {
      return a.isSpecialEstimate ? 1 : -1;
    }
    return b.estimatedProb - a.estimatedProb || b.expectedValue - a.expectedValue;
  });

  const valueBetCount = evaluated.filter((s) => s.isValueBet).length;
  const confirmedSelections = evaluated.filter((s) => !s.isSpecialEstimate);
  const bestPool = confirmedSelections.length > 0 ? confirmedSelections : evaluated;

  const bestSelection =
    [...bestPool].sort((a, b) => {
      const scoreA = a.estimatedProb * 0.72 + Math.max(-0.08, a.expectedValue) * 1.25;
      const scoreB = b.estimatedProb * 0.72 + Math.max(-0.08, b.expectedValue) * 1.25;
      return scoreB - scoreA;
    })[0] ?? null;

  const strongDrops = evaluated
    .filter((s) => s.oddsMovement?.isStrongDrop)
    .sort((a, b) => (a.oddsMovement?.deltaPct ?? 0) - (b.oddsMovement?.deltaPct ?? 0));

  return {
    ...match,
    dayLabel,
    isPreMatch,
    availableOnBetano: effectiveOddsSource === "betano",
    oddsSource: effectiveOddsSource,
    bookmakerLabel: effectiveBookLabel,
    hasOdds: confirmedSelections.length > 0,
    onDemandAnalyzed: Boolean(onDemandAnalysis || hasCustomOverrideForMatch),
    predictionAdvice: onDemandAnalysis?.prediction?.advice,
    oddsLastUpdated:
      oddsEntry?.lastUpdated ?? onDemandAnalysis?.updatedAt ?? null,
    selections: evaluated,
    bestSelection,
    valueBetCount,
    droppingOddsCount: strongDrops.length,
    topDroppingSelection: strongDrops[0] ?? null,
  };
}

function buildSynthesizedMatchFromOdds(
  entry: BetanoOddsEntry,
  todayKeyLima?: string,
  timeZone: string = DEFAULT_TIMEZONE,
  nowMs?: number
): MatchItem {
  const effectiveNowMs = nowMs ?? Date.now();
  const sport: SportType = entry.sport ?? "football";
  const commenceTime = entry.commenceTime ?? new Date(effectiveNowMs).toISOString();
  const dayLabel = todayKeyLima
    ? getPeruDayLabel(commenceTime, todayKeyLima, timeZone)
    : "Hoy";
  const alreadyStarted = new Date(commenceTime).getTime() <= effectiveNowMs;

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
    status: alreadyStarted ? "live" : "scheduled",
    rawStatusCode: alreadyStarted ? "LIVE" : "NS",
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
 * Cross-matches fixtures from API-Football with The Odds API using flexible team similarity
 * + ±3h kickoff proximity, merges on-demand analyses and user manual Betano odds, and sorts
 * strictly: 1. Football -> 2. NBA -> 3. Other.
 */
export function analyzeMatchesWithOdds(
  matches: MatchItem[],
  oddsByMatch: Record<string, BetanoOddsEntry>,
  oddsEntries?: BetanoOddsEntry[],
  todayKeyLima?: string,
  timeZone: string = DEFAULT_TIMEZONE,
  customOddsOverrides: Record<string, number> = {},
  onDemandAnalyses: Record<string, MatchAnalyzeApiResponse> = {},
  oddsMovements: Record<string, OddsMovement> = {},
  nowMs?: number
): MatchWithAnalysis[] {
  const effectiveNowMs = nowMs ?? Date.now();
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
        return fixturesMatchFlexibly(
          match.homeTeam,
          match.awayTeam,
          match.commenceTime,
          candidate.homeTeam,
          candidate.awayTeam,
          candidate.commenceTime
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
      customOddsOverrides,
      onDemandAnalyses[match.id],
      oddsMovements,
      effectiveNowMs
    );
  });

  const synthesizedFromOdds: MatchWithAnalysis[] = [];
  for (const entry of allOddsEntries) {
    if (matchedOddsIds.has(entry.matchId)) continue;
    if (!entry.outcomes || entry.outcomes.length === 0) continue;

    const alreadyExists = matches.some((m) =>
      fixturesMatchFlexibly(
        m.homeTeam,
        m.awayTeam,
        m.commenceTime,
        entry.homeTeam,
        entry.awayTeam,
        entry.commenceTime
      )
    );
    if (alreadyExists) continue;

    const syntheticMatch = buildSynthesizedMatchFromOdds(
      entry,
      todayKeyLima,
      timeZone,
      effectiveNowMs
    );
    synthesizedFromOdds.push(
      evaluateMatchMarkets(
        syntheticMatch,
        entry,
        todayKeyLima,
        timeZone,
        customOddsOverrides,
        onDemandAnalyses[syntheticMatch.id],
        oddsMovements,
        effectiveNowMs
      )
    );
  }

  const combined = [...analyzedFromMatches, ...synthesizedFromOdds];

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
  includeReferenceOdds = true,
  nowMs?: number
): EvaluatedSelection[] {
  const effectiveNowMs = nowMs ?? Date.now();
  return analyzedMatches
    .filter(
      (m) =>
        m.isPreMatch &&
        isMatchUpcomingPreMatch(m, effectiveNowMs) &&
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
  limit = 3,
  nowMs?: number
): { selections: EvaluatedSelection[]; isFallbackHighProb: boolean } {
  const effectiveNowMs = nowMs ?? Date.now();
  const evPicks = getAllValueBets(analyzedMatches, includeReferenceOdds, effectiveNowMs);
  if (evPicks.length > 0) {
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
        m.isPreMatch &&
        isMatchUpcomingPreMatch(m, effectiveNowMs) &&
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
