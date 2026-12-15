import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_TIMEZONE, getDateKeyInTimezone, normalizeTeamName } from "@/lib/formatters";
import { getMockBetanoOdds, getMockMatchesForDate } from "@/lib/mockData";
import type {
  BetanoOddsEntry,
  BetanoOutcome,
  MarketType,
  OddsApiResponse,
} from "@/types/betting";

interface TheOddsApiOutcome {
  name: string;
  price: number;
  point?: number;
}

interface TheOddsApiMarket {
  key: string;
  last_update?: string;
  outcomes: TheOddsApiOutcome[];
}

interface TheOddsApiBookmaker {
  key: string;
  title: string;
  last_update: string;
  markets: TheOddsApiMarket[];
}

interface TheOddsApiEvent {
  id: string;
  sport_key: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers: TheOddsApiBookmaker[];
}

const SPORT_KEYS = [
  "soccer_spain_la_liga",
  "soccer_epl",
  "soccer_uefa_champs_league",
  "basketball_nba",
];

function mapTheOddsOutcomes(
  matchId: string,
  event: TheOddsApiEvent,
  betanoBookmaker: TheOddsApiBookmaker
): BetanoOutcome[] {
  const outcomes: BetanoOutcome[] = [];
  const normHome = normalizeTeamName(event.home_team);
  const normAway = normalizeTeamName(event.away_team);

  for (const market of betanoBookmaker.markets) {
    if (market.key !== "h2h" && market.key !== "totals" && market.key !== "spreads") {
      continue;
    }
    const marketType = market.key as MarketType;

    for (const o of market.outcomes) {
      if (typeof o.price !== "number" || o.price <= 1.01) continue;

      if (marketType === "h2h") {
        const normName = normalizeTeamName(o.name);
        const side =
          normName === normHome
            ? "home"
            : normName === normAway
              ? "away"
              : "draw";
        const label =
          side === "draw"
            ? "Empate"
            : `${o.name} gana`;
        const shortLabel =
          side === "home"
            ? `1 · ${o.name.slice(0, 12)}`
            : side === "away"
              ? `2 · ${o.name.slice(0, 12)}`
              : "X · Empate";

        outcomes.push({
          selectionId: `${matchId}:h2h:${side}`,
          matchId,
          marketType,
          label,
          shortLabel,
          side,
          odds: Number(o.price.toFixed(2)),
          bookmaker: "betano",
        });
      } else if (marketType === "totals") {
        const isOver = o.name.toLowerCase().startsWith("over");
        const side = isOver ? "over" : "under";
        const point = typeof o.point === "number" ? o.point : 2.5;
        const unit = event.sport_key.startsWith("basketball") ? "pts" : "goles";

        outcomes.push({
          selectionId: `${matchId}:totals:${side}:${point}`,
          matchId,
          marketType,
          label: `${isOver ? "Más" : "Menos"} de ${point} ${unit}`,
          shortLabel: `${isOver ? "Over" : "Under"} ${point}`,
          side,
          point,
          odds: Number(o.price.toFixed(2)),
          bookmaker: "betano",
        });
      } else if (marketType === "spreads") {
        const normName = normalizeTeamName(o.name);
        const side = normName === normHome ? "home" : "away";
        const point = typeof o.point === "number" ? o.point : 0;
        const formattedPoint = point > 0 ? `+${point}` : String(point);

        outcomes.push({
          selectionId: `${matchId}:spreads:${side}:${formattedPoint}`,
          matchId,
          marketType,
          label: `${o.name} ${formattedPoint}`,
          shortLabel: `${o.name.slice(0, 10)} ${formattedPoint}`,
          side,
          point,
          odds: Number(o.price.toFixed(2)),
          bookmaker: "betano",
        });
      }
    }
  }

  return outcomes;
}

export async function GET(request: NextRequest) {
  const tzParam = request.nextUrl.searchParams.get("tz") || DEFAULT_TIMEZONE;
  const dateKey = getDateKeyInTimezone(new Date(), tzParam);
  const updatedAt = new Date().toISOString();

  const oddsApiKey = process.env.THE_ODDS_API_KEY?.trim();

  if (!oddsApiKey) {
    const payload: OddsApiResponse = {
      source: "mock",
      bookmaker: "betano",
      updatedAt,
      oddsByMatch: getMockBetanoOdds(updatedAt),
      notice:
        "Modo Datos de Prueba activo: agrega THE_ODDS_API_KEY en Vercel para verificar cuotas reales de Betano.",
    };
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=900, stale-while-revalidate=300",
      },
    });
  }

  try {
    const requests = SPORT_KEYS.map(async (sportKey) => {
      const url = new URL(`https://api.the-odds-api.com/v4/sports/${sportKey}/odds/`);
      url.searchParams.set("apiKey", oddsApiKey);
      url.searchParams.set("regions", "eu,us");
      url.searchParams.set("markets", "h2h,totals,spreads");
      url.searchParams.set("bookmakers", "betano");
      url.searchParams.set("oddsFormat", "decimal");

      const res = await fetch(url.toString(), {
        // 15-minute server cache to protect free-tier quota
        next: { revalidate: 900 },
      });

      if (!res.ok) return [] as TheOddsApiEvent[];
      const json = (await res.json()) as TheOddsApiEvent[];
      return Array.isArray(json) ? json : [];
    });

    const settled = await Promise.all(requests);
    const allEvents = settled.flat();

    if (allEvents.length === 0) {
      const payload: OddsApiResponse = {
        source: "mock",
        bookmaker: "betano",
        updatedAt,
        oddsByMatch: getMockBetanoOdds(updatedAt),
        notice:
          "Betano no devolvió eventos activos en The Odds API para estas ligas; mostrando cuotas de prueba.",
      };
      return NextResponse.json(payload);
    }

    // Build lookup by normalized team pair so client/matches can cross-match live fixtures
    const oddsByMatch: Record<string, BetanoOddsEntry> = {};
    const mockMatches = getMockMatchesForDate(dateKey, tzParam);

    for (const event of allEvents) {
      const betano = event.bookmakers.find(
        (b) => b.key.toLowerCase() === "betano"
      );

      const normKey = `${normalizeTeamName(event.home_team)}__${normalizeTeamName(event.away_team)}`;
      const matchedLocal = mockMatches.find(
        (m) =>
          `${normalizeTeamName(m.homeTeam)}__${normalizeTeamName(m.awayTeam)}` === normKey
      );

      const matchId = matchedLocal?.id ?? event.id;
      const outcomes = betano ? mapTheOddsOutcomes(matchId, event, betano) : [];

      const entry: BetanoOddsEntry = {
        matchId,
        homeTeam: event.home_team,
        awayTeam: event.away_team,
        availableOnBetano: Boolean(betano && outcomes.length > 0),
        lastUpdated: betano?.last_update ?? updatedAt,
        outcomes,
      };

      oddsByMatch[matchId] = entry;
      oddsByMatch[normKey] = entry;
    }

    const payload: OddsApiResponse = {
      source: "live",
      bookmaker: "betano",
      updatedAt,
      oddsByMatch,
    };

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=900, stale-while-revalidate=300",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error de conexión";
    const payload: OddsApiResponse = {
      source: "mock",
      bookmaker: "betano",
      updatedAt,
      oddsByMatch: getMockBetanoOdds(updatedAt),
      notice: `Fallback a Mock Mode en cuotas Betano (${message}).`,
    };
    return NextResponse.json(payload);
  }
}
