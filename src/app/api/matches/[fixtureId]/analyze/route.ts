import { NextRequest, NextResponse } from "next/server";
import { normalizeTeamName } from "@/lib/formatters";
import type {
  BetanoOddsEntry,
  BetanoOutcome,
  MatchAnalyzeApiResponse,
  OnDemandPrediction,
  SportType,
} from "@/types/betting";

interface ApiFootballOddValue {
  value: string;
  odd: string;
}

interface ApiFootballOddBet {
  id: number;
  name: string;
  values: ApiFootballOddValue[];
}

interface ApiFootballOddBookmaker {
  id: number;
  name: string;
  bets: ApiFootballOddBet[];
}

interface ApiFootballOddsPayload {
  response?: Array<{
    fixture: { id: number };
    update?: string;
    bookmakers: ApiFootballOddBookmaker[];
  }>;
}

interface ApiFootballPredictionsPayload {
  response?: Array<{
    predictions?: {
      advice?: string;
      under_over?: string | null;
      goals?: { home?: string | null; away?: string | null };
      percent?: { home?: string; draw?: string; away?: string };
    };
    teams?: {
      home?: {
        league?: {
          goals?: {
            for?: { average?: { total?: string } };
            against?: { average?: { total?: string } };
          };
        };
      };
      away?: {
        league?: {
          goals?: {
            for?: { average?: { total?: string } };
            against?: { average?: { total?: string } };
          };
        };
      };
    };
  }>;
}

function parsePercent(val?: string): number {
  if (!val) return 0;
  const num = Number(val.replace("%", "").trim());
  return Number.isFinite(num) ? num / 100 : 0;
}

function parseOptionalNumber(val?: string | null): number | undefined {
  if (!val) return undefined;
  const cleaned = val.replace(/[^0-9.-]/g, "");
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.abs(num) : undefined;
}

/**
 * Extracts 1X2, Double Chance, Goals Over/Under, BTTS, Corners, and Cards
 * from API-Football /odds?fixture={id}, prioritizing Betano or computing bookmaker consensus.
 */
function parseApiFootballFixtureOdds(
  matchId: string,
  homeTeam: string,
  awayTeam: string,
  bookmakers: ApiFootballOddBookmaker[],
  updatedAt: string
): BetanoOddsEntry | null {
  if (bookmakers.length === 0) return null;

  const betanoBook = bookmakers.find((b) => b.name.toLowerCase().includes("betano"));
  const isBetano = Boolean(betanoBook);
  const selectedBooks = betanoBook ? [betanoBook] : bookmakers.slice(0, 6);
  const oddsSource: "betano" | "reference" = isBetano ? "betano" : "reference";
  const bookmakerLabel = isBetano
    ? "Betano"
    : selectedBooks.length === 1
      ? `Ref. ${selectedBooks[0].name}`
      : `Ref. API-Football (${selectedBooks.length} casas)`;

  // Accumulate prices per selection key so we average across available books cleanly
  interface Bucket {
    outcome: Omit<BetanoOutcome, "odds">;
    prices: number[];
  }
  const buckets = new Map<string, Bucket>();

  const pushOdd = (key: string, outcome: Omit<BetanoOutcome, "odds">, rawOdd: string) => {
    const price = Number(rawOdd);
    if (!Number.isFinite(price) || price <= 1.03) return;
    const existing = buckets.get(key);
    if (existing) {
      existing.prices.push(price);
    } else {
      buckets.set(key, { outcome, prices: [price] });
    }
  };

  for (const book of selectedBooks) {
    for (const bet of book.bets) {
      const lower = bet.name.toLowerCase();

      // 1. Match Winner (1X2)
      if (bet.id === 1 || lower === "match winner") {
        for (const v of bet.values) {
          const val = v.value.toLowerCase();
          if (val === "home" || val === "1") {
            pushOdd(
              "h2h:home",
              {
                selectionId: `${matchId}:h2h:home:main`,
                matchId,
                marketType: "h2h",
                category: "principal",
                label: `${homeTeam} gana`,
                shortLabel: `1 · ${homeTeam.slice(0, 12)}`,
                side: "home",
                bookmaker: isBetano ? "betano" : "api_football_consensus",
                oddsSource,
                bookmakerLabel,
              },
              v.odd
            );
          } else if (val === "draw" || val === "x") {
            pushOdd(
              "h2h:draw",
              {
                selectionId: `${matchId}:h2h:draw:main`,
                matchId,
                marketType: "h2h",
                category: "principal",
                label: "Empate",
                shortLabel: "X · Empate",
                side: "draw",
                bookmaker: isBetano ? "betano" : "api_football_consensus",
                oddsSource,
                bookmakerLabel,
              },
              v.odd
            );
          } else if (val === "away" || val === "2") {
            pushOdd(
              "h2h:away",
              {
                selectionId: `${matchId}:h2h:away:main`,
                matchId,
                marketType: "h2h",
                category: "principal",
                label: `${awayTeam} gana`,
                shortLabel: `2 · ${awayTeam.slice(0, 12)}`,
                side: "away",
                bookmaker: isBetano ? "betano" : "api_football_consensus",
                oddsSource,
                bookmakerLabel,
              },
              v.odd
            );
          }
        }
      }

      // 2. Double Chance (1X, X2, 12)
      if (bet.id === 12 || lower === "double chance") {
        for (const v of bet.values) {
          const val = v.value.toLowerCase();
          if (val.includes("home/draw") || val === "1x") {
            pushOdd(
              "double_chance:1x",
              {
                selectionId: `${matchId}:double_chance:1x:main`,
                matchId,
                marketType: "double_chance",
                category: "principal",
                label: `Doble Op. 1X (${homeTeam} o Empate)`,
                shortLabel: "1X",
                side: "1x",
                bookmaker: isBetano ? "betano" : "api_football_consensus",
                oddsSource,
                bookmakerLabel,
              },
              v.odd
            );
          } else if (val.includes("draw/away") || val === "x2") {
            pushOdd(
              "double_chance:x2",
              {
                selectionId: `${matchId}:double_chance:x2:main`,
                matchId,
                marketType: "double_chance",
                category: "principal",
                label: `Doble Op. X2 (Empate o ${awayTeam})`,
                shortLabel: "X2",
                side: "x2",
                bookmaker: isBetano ? "betano" : "api_football_consensus",
                oddsSource,
                bookmakerLabel,
              },
              v.odd
            );
          } else if (val.includes("home/away") || val === "12") {
            pushOdd(
              "double_chance:12",
              {
                selectionId: `${matchId}:double_chance:12:main`,
                matchId,
                marketType: "double_chance",
                category: "principal",
                label: "Doble Op. 12 (Sin Empate)",
                shortLabel: "12",
                side: "12",
                bookmaker: isBetano ? "betano" : "api_football_consensus",
                oddsSource,
                bookmakerLabel,
              },
              v.odd
            );
          }
        }
      }

      // 3. Goals Over/Under (+1.5, +2.5, -3.5)
      if (bet.id === 5 || lower === "goals over/under") {
        for (const v of bet.values) {
          const m = v.value.match(/^(Over|Under)\s+([0-9.]+)$/i);
          if (!m) continue;
          const side = m[1].toLowerCase() === "over" ? "over" : "under";
          const point = Number(m[2]);
          if (point !== 1.5 && point !== 2.5 && point !== 3.5) continue;
          pushOdd(
            `totals:${side}:${point}`,
            {
              selectionId: `${matchId}:totals:${side}:${point}`,
              matchId,
              marketType: "totals",
              category: "goals_btts",
              label: `${side === "over" ? "Más" : "Menos"} de ${point} goles`,
              shortLabel: `${side === "over" ? "Over" : "Under"} ${point}`,
              side,
              point,
              bookmaker: isBetano ? "betano" : "api_football_consensus",
              oddsSource,
              bookmakerLabel,
            },
            v.odd
          );
        }
      }

      // 4. Both Teams Score (BTTS)
      if (bet.id === 8 || lower.includes("both teams score")) {
        for (const v of bet.values) {
          const val = v.value.toLowerCase();
          if (val !== "yes" && val !== "no") continue;
          const isYes = val === "yes";
          pushOdd(
            `btts:${val}`,
            {
              selectionId: `${matchId}:btts:${val}:main`,
              matchId,
              marketType: "btts",
              category: "goals_btts",
              label: isYes ? "Ambos Anotan — Sí" : "Ambos Anotan — No",
              shortLabel: isYes ? "BTTS Sí" : "BTTS No",
              side: isYes ? "yes" : "no",
              bookmaker: isBetano ? "betano" : "api_football_consensus",
              oddsSource,
              bookmakerLabel,
            },
            v.odd
          );
        }
      }

      // 5. Corners Over/Under
      if (bet.id === 45 || lower.includes("corners over")) {
        for (const v of bet.values) {
          const m = v.value.match(/^(Over|Under)\s+([0-9.]+)$/i);
          if (!m) continue;
          const side = m[1].toLowerCase() === "over" ? "over" : "under";
          const point = Number(m[2]);
          if (point !== 8.5 && point !== 9.5 && point !== 10.5) continue;
          pushOdd(
            `corners:${side}:${point}`,
            {
              selectionId: `${matchId}:corners:${side}:${point}`,
              matchId,
              marketType: "corners",
              category: "specials",
              label: `${side === "over" ? "Más" : "Menos"} de ${point} córners`,
              shortLabel: `Córners ${side === "over" ? "+" : "-"}${point}`,
              side,
              point,
              bookmaker: isBetano ? "betano" : "api_football_consensus",
              oddsSource,
              bookmakerLabel,
            },
            v.odd
          );
        }
      }

      // 6. Cards Over/Under
      if (bet.id === 80 || lower.includes("cards over")) {
        for (const v of bet.values) {
          const m = v.value.match(/^(Over|Under)\s+([0-9.]+)$/i);
          if (!m) continue;
          const side = m[1].toLowerCase() === "over" ? "over" : "under";
          const point = Number(m[2]);
          if (point !== 3.5 && point !== 4.5 && point !== 5.5) continue;
          pushOdd(
            `cards:${side}:${point}`,
            {
              selectionId: `${matchId}:cards:${side}:${point}`,
              matchId,
              marketType: "cards",
              category: "specials",
              label: `${side === "over" ? "Más" : "Menos"} de ${point} tarjetas`,
              shortLabel: `Tarjetas ${side === "over" ? "+" : "-"}${point}`,
              side,
              point,
              bookmaker: isBetano ? "betano" : "api_football_consensus",
              oddsSource,
              bookmakerLabel,
            },
            v.odd
          );
        }
      }
    }
  }

  const outcomes: BetanoOutcome[] = Array.from(buckets.values()).map(({ outcome, prices }) => ({
    ...outcome,
    odds: Number((prices.reduce((s, p) => s + p, 0) / prices.length).toFixed(2)),
  }));

  if (outcomes.length === 0) return null;

  return {
    matchId,
    homeTeam,
    awayTeam,
    availableOnBetano: isBetano,
    oddsSource,
    bookmakerLabel,
    lastUpdated: updatedAt,
    outcomes,
    sport: "football",
  };
}

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/matches/[fixtureId]/analyze">
) {
  const { fixtureId } = await ctx.params;
  const homeTeam = request.nextUrl.searchParams.get("home") || "Local";
  const awayTeam = request.nextUrl.searchParams.get("away") || "Visitante";
  const matchId = request.nextUrl.searchParams.get("matchId") || fixtureId;
  const sport = (request.nextUrl.searchParams.get("sport") || "football") as SportType;
  const updatedAt = new Date().toISOString();

  // Extract numeric API-Football ID (handles both "fb-12345" and "12345")
  const numericId = fixtureId.replace(/^fb-/, "");
  const isNumericApiFootballId = /^\d+$/.test(numericId);
  const apiFootballKey = process.env.API_FOOTBALL_KEY?.trim();

  if (!apiFootballKey || !isNumericApiFootballId || sport !== "football") {
    const payload: MatchAnalyzeApiResponse = {
      fixtureId,
      source: "mock",
      updatedAt,
      oddsEntry: null,
      prediction: null,
      notice:
        sport !== "football"
          ? "Análisis cuantitativo listo: ingresa tu cuota de Betano para calcular stake y EV."
          : !apiFootballKey
            ? "Modo Prueba: usa el campo editable de cuota Betano para calcular tu apuesta al instante."
            : "Partido sin ID de API-Football: proyección estadística lista para ingresar tu cuota de Betano.",
    };
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=600",
      },
    });
  }

  try {
    const oddsUrl = new URL("https://v3.football.api-sports.io/odds");
    oddsUrl.searchParams.set("fixture", numericId);

    const predUrl = new URL("https://v3.football.api-sports.io/predictions");
    predUrl.searchParams.set("fixture", numericId);

    // Fetch odds and predictions in parallel with 30-min server cache (revalidate: 1800)
    const [oddsRes, predRes] = await Promise.all([
      fetch(oddsUrl.toString(), {
        headers: { "x-apisports-key": apiFootballKey },
        next: { revalidate: 1800 },
      }),
      fetch(predUrl.toString(), {
        headers: { "x-apisports-key": apiFootballKey },
        next: { revalidate: 1800 },
      }),
    ]);

    let oddsEntry: BetanoOddsEntry | null = null;
    if (oddsRes.ok) {
      const oddsData = (await oddsRes.json()) as ApiFootballOddsPayload;
      const first = oddsData.response?.[0];
      if (first?.bookmakers?.length) {
        oddsEntry = parseApiFootballFixtureOdds(
          matchId,
          homeTeam,
          awayTeam,
          first.bookmakers,
          first.update || updatedAt
        );
      }
    }

    let prediction: OnDemandPrediction | null = null;
    if (predRes.ok) {
      const predData = (await predRes.json()) as ApiFootballPredictionsPayload;
      const item = predData.response?.[0];
      if (item?.predictions) {
        const pHome = parsePercent(item.predictions.percent?.home);
        const pDraw = parsePercent(item.predictions.percent?.draw);
        const pAway = parsePercent(item.predictions.percent?.away);
        const sum = pHome + pDraw + pAway;

        if (sum > 0.2) {
          prediction = {
            percentHome: pHome / sum,
            percentDraw: pDraw / sum,
            percentAway: pAway / sum,
            advice: item.predictions.advice || undefined,
            underOver: item.predictions.under_over || undefined,
            goalsHome: parseOptionalNumber(item.predictions.goals?.home),
            goalsAway: parseOptionalNumber(item.predictions.goals?.away),
            homeAvgScored: parseOptionalNumber(
              item.teams?.home?.league?.goals?.for?.average?.total
            ),
            homeAvgConceded: parseOptionalNumber(
              item.teams?.home?.league?.goals?.against?.average?.total
            ),
            awayAvgScored: parseOptionalNumber(
              item.teams?.away?.league?.goals?.for?.average?.total
            ),
            awayAvgConceded: parseOptionalNumber(
              item.teams?.away?.league?.goals?.against?.average?.total
            ),
          };
        }
      }
    }

    // Ensure normalized team key metadata stays clean
    if (oddsEntry && !normalizeTeamName(oddsEntry.homeTeam)) {
      oddsEntry.homeTeam = homeTeam;
      oddsEntry.awayTeam = awayTeam;
    }

    const payload: MatchAnalyzeApiResponse = {
      fixtureId,
      source: "live",
      updatedAt,
      oddsEntry,
      prediction,
      notice:
        !oddsEntry && !prediction
          ? "API-Football no tiene cuotas previas para este encuentro; ingresa la cuota de Betano manualmente para calcular tu apuesta."
          : !oddsEntry
            ? "Predicción estadística cargada de API-Football. Ingresa la cuota que ves en Betano para calcular stake y EV."
            : undefined,
    };

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=600",
      },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Error consultando API-Football";
    const payload: MatchAnalyzeApiResponse = {
      fixtureId,
      source: "live",
      updatedAt,
      oddsEntry: null,
      prediction: null,
      notice: `No se pudo enriquecer desde API-Football (${detail}). Puedes ingresar la cuota de Betano manualmente.`,
    };
    return NextResponse.json(payload);
  }
}
