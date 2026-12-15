import { NextRequest, NextResponse } from "next/server";
import {
  DEFAULT_TIMEZONE,
  getDateKeyInTimezone,
  getPeruDayLabel,
  getTomorrowDateKeyInTimezone,
  isWithinPeruWindow,
  normalizeTeamName,
} from "@/lib/formatters";
import { getMockBetanoOdds } from "@/lib/mockData";
import type {
  BetanoOddsEntry,
  BetanoOutcome,
  MarketType,
  OddsApiResponse,
  SportType,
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
  sport_title?: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers: TheOddsApiBookmaker[];
}

const SECONDARY_SPORT_KEYS = [
  "basketball_nba",
  "soccer_epl",
  "soccer_spain_la_liga",
  "soccer_italy_serie_a",
  "soccer_germany_bundesliga",
  "soccer_uefa_champs_league",
];

function inferSportFromKey(sportKey: string): SportType | null {
  if (sportKey.startsWith("soccer_")) return "football";
  if (sportKey.startsWith("basketball_")) return "basketball";
  return null;
}

function inferLeagueName(event: TheOddsApiEvent): string {
  if (event.sport_title) return event.sport_title;
  const key = event.sport_key;
  if (key === "basketball_nba") return "NBA";
  if (key === "soccer_epl") return "Premier League";
  if (key === "soccer_spain_la_liga") return "LaLiga";
  if (key === "soccer_italy_serie_a") return "Serie A";
  if (key === "soccer_germany_bundesliga") return "Bundesliga";
  if (key === "soccer_uefa_champs_league") return "UEFA Champions League";
  return key
    .replace(/^(soccer|basketball)_/, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function mapSingleBookmakerOutcomes(
  matchId: string,
  event: TheOddsApiEvent,
  bookmaker: TheOddsApiBookmaker,
  oddsSource: "betano" | "reference",
  bookmakerLabel: string
): BetanoOutcome[] {
  const outcomes: BetanoOutcome[] = [];
  const normHome = normalizeTeamName(event.home_team);
  const normAway = normalizeTeamName(event.away_team);
  const isBasketball = event.sport_key.startsWith("basketball_");

  for (const market of bookmaker.markets) {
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
            : isBasketball
              ? `${o.name} ML`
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
          bookmaker: bookmaker.key,
          oddsSource,
          bookmakerLabel,
        });
      } else if (marketType === "totals") {
        const isOver = o.name.toLowerCase().startsWith("over");
        const side = isOver ? "over" : "under";
        const point = typeof o.point === "number" ? o.point : isBasketball ? 220.5 : 2.5;
        const unit = isBasketball ? "pts" : "goles";

        outcomes.push({
          selectionId: `${matchId}:totals:${side}:${point}`,
          matchId,
          marketType,
          label: `${isOver ? "Más" : "Menos"} de ${point} ${unit}`,
          shortLabel: `${isOver ? "Over" : "Under"} ${point}`,
          side,
          point,
          odds: Number(o.price.toFixed(2)),
          bookmaker: bookmaker.key,
          oddsSource,
          bookmakerLabel,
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
          bookmaker: bookmaker.key,
          oddsSource,
          bookmakerLabel,
        });
      }
    }
  }

  return outcomes;
}

/**
 * Computes consensus average reference odds across all available bookmakers (eu/us/uk)
 * when Betano is not directly listed on The Odds API for a given fixture.
 */
function buildConsensusReferenceOutcomes(
  matchId: string,
  event: TheOddsApiEvent,
  bookmakers: TheOddsApiBookmaker[]
): { outcomes: BetanoOutcome[]; bookmakerLabel: string; lastUpdated: string } {
  const validBooks = bookmakers.filter((b) => b.markets && b.markets.length > 0);
  if (validBooks.length === 0) {
    return {
      outcomes: [],
      bookmakerLabel: "Sin cuotas",
      lastUpdated: new Date().toISOString(),
    };
  }

  const label =
    validBooks.length === 1
      ? `Ref. ${validBooks[0].title}`
      : `Ref. Mercado (${validBooks.length} casas)`;

  const lastUpdated = validBooks[0].last_update || new Date().toISOString();

  // If only 1 bookmaker exists, map directly as reference
  if (validBooks.length === 1) {
    return {
      outcomes: mapSingleBookmakerOutcomes(matchId, event, validBooks[0], "reference", label),
      bookmakerLabel: label,
      lastUpdated,
    };
  }

  const normHome = normalizeTeamName(event.home_team);
  const normAway = normalizeTeamName(event.away_team);
  const isBasketball = event.sport_key.startsWith("basketball_");
  const outcomes: BetanoOutcome[] = [];

  // 1. H2H consensus average
  const h2hBuckets: Record<"home" | "away" | "draw", number[]> = {
    home: [],
    away: [],
    draw: [],
  };

  for (const book of validBooks) {
    const h2hMarket = book.markets.find((m) => m.key === "h2h");
    if (!h2hMarket) continue;
    for (const o of h2hMarket.outcomes) {
      if (typeof o.price !== "number" || o.price <= 1.01) continue;
      const normName = normalizeTeamName(o.name);
      if (normName === normHome) h2hBuckets.home.push(o.price);
      else if (normName === normAway) h2hBuckets.away.push(o.price);
      else h2hBuckets.draw.push(o.price);
    }
  }

  const avg = (arr: number[]) =>
    arr.length > 0 ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(2)) : 0;

  if (h2hBuckets.home.length > 0) {
    outcomes.push({
      selectionId: `${matchId}:h2h:home`,
      matchId,
      marketType: "h2h",
      label: isBasketball ? `${event.home_team} ML` : `${event.home_team} gana`,
      shortLabel: `1 · ${event.home_team.slice(0, 12)}`,
      side: "home",
      odds: avg(h2hBuckets.home),
      bookmaker: "consensus",
      oddsSource: "reference",
      bookmakerLabel: label,
    });
  }
  if (h2hBuckets.draw.length > 0 && !isBasketball) {
    outcomes.push({
      selectionId: `${matchId}:h2h:draw`,
      matchId,
      marketType: "h2h",
      label: "Empate",
      shortLabel: "X · Empate",
      side: "draw",
      odds: avg(h2hBuckets.draw),
      bookmaker: "consensus",
      oddsSource: "reference",
      bookmakerLabel: label,
    });
  }
  if (h2hBuckets.away.length > 0) {
    outcomes.push({
      selectionId: `${matchId}:h2h:away`,
      matchId,
      marketType: "h2h",
      label: isBasketball ? `${event.away_team} ML` : `${event.away_team} gana`,
      shortLabel: `2 · ${event.away_team.slice(0, 12)}`,
      side: "away",
      odds: avg(h2hBuckets.away),
      bookmaker: "consensus",
      oddsSource: "reference",
      bookmakerLabel: label,
    });
  }

  // 2. Totals consensus average on the modal (most common) line across bookmakers
  const totalsByLine = new Map<number, { over: number[]; under: number[] }>();
  for (const book of validBooks) {
    const totalsMarket = book.markets.find((m) => m.key === "totals");
    if (!totalsMarket) continue;
    for (const o of totalsMarket.outcomes) {
      if (typeof o.price !== "number" || o.price <= 1.01) continue;
      if (typeof o.point !== "number") continue;
      const bucket = totalsByLine.get(o.point) ?? { over: [], under: [] };
      if (o.name.toLowerCase().startsWith("over")) bucket.over.push(o.price);
      else bucket.under.push(o.price);
      totalsByLine.set(o.point, bucket);
    }
  }

  let bestLine: number | null = null;
  let bestLineCount = 0;
  for (const [line, bucket] of totalsByLine.entries()) {
    const count = bucket.over.length + bucket.under.length;
    if (count > bestLineCount && bucket.over.length > 0 && bucket.under.length > 0) {
      bestLine = line;
      bestLineCount = count;
    }
  }

  if (bestLine !== null) {
    const bucket = totalsByLine.get(bestLine)!;
    const unit = isBasketball ? "pts" : "goles";
    outcomes.push(
      {
        selectionId: `${matchId}:totals:over:${bestLine}`,
        matchId,
        marketType: "totals",
        label: `Más de ${bestLine} ${unit}`,
        shortLabel: `Over ${bestLine}`,
        side: "over",
        point: bestLine,
        odds: avg(bucket.over),
        bookmaker: "consensus",
        oddsSource: "reference",
        bookmakerLabel: label,
      },
      {
        selectionId: `${matchId}:totals:under:${bestLine}`,
        matchId,
        marketType: "totals",
        label: `Menos de ${bestLine} ${unit}`,
        shortLabel: `Under ${bestLine}`,
        side: "under",
        point: bestLine,
        odds: avg(bucket.under),
        bookmaker: "consensus",
        oddsSource: "reference",
        bookmakerLabel: label,
      }
    );
  }

  return { outcomes, bookmakerLabel: label, lastUpdated };
}

async function fetchOddsSportEndpoint(
  sportKey: string,
  oddsApiKey: string
): Promise<{
  events: TheOddsApiEvent[];
  httpStatus: number;
  remainingQuota?: string;
  errorDetail?: string;
}> {
  const url = new URL(`https://api.the-odds-api.com/v4/sports/${sportKey}/odds/`);
  url.searchParams.set("apiKey", oddsApiKey);
  url.searchParams.set("regions", "eu,us,uk");
  url.searchParams.set("markets", "h2h,totals");
  url.searchParams.set("oddsFormat", "decimal");

  const res = await fetch(url.toString(), {
    // 15-minute server cache to protect free-tier quota
    next: { revalidate: 900 },
  });

  const remainingQuota = res.headers.get("x-requests-remaining") ?? undefined;

  if (!res.ok) {
    let detail = `The Odds API HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { message?: string };
      if (errBody?.message) detail = `${detail}: ${errBody.message}`;
    } catch {
      // ignore non-json error body
    }
    return {
      events: [],
      httpStatus: res.status,
      remainingQuota,
      errorDetail: detail,
    };
  }

  const json = (await res.json()) as TheOddsApiEvent[];
  return {
    events: Array.isArray(json) ? json : [],
    httpStatus: res.status,
    remainingQuota,
  };
}

export async function GET(request: NextRequest) {
  const now = new Date();
  const tzParam = request.nextUrl.searchParams.get("tz") || DEFAULT_TIMEZONE;
  const todayLima = getDateKeyInTimezone(now, tzParam);
  const tomorrowLima = getTomorrowDateKeyInTimezone(now, tzParam);
  const updatedAt = now.toISOString();

  const oddsApiKey = process.env.THE_ODDS_API_KEY?.trim();

  if (!oddsApiKey) {
    const mockMap = getMockBetanoOdds(updatedAt, todayLima, tzParam);
    const entries = Object.values(mockMap);
    const betanoCount = entries.filter((e) => e.oddsSource === "betano").length;
    const referenceCount = entries.filter((e) => e.oddsSource === "reference").length;

    const payload: OddsApiResponse = {
      source: "mock",
      bookmaker: "betano",
      date: todayLima,
      tomorrowDate: tomorrowLima,
      timezone: tzParam,
      updatedAt,
      oddsByMatch: mockMap,
      oddsEntries: entries,
      notice:
        "Modo Datos de Prueba activo: agrega THE_ODDS_API_KEY en Vercel para consultar cuotas reales.",
      diagnostics: {
        provider: "mock",
        status: "mock",
        betanoCount,
        referenceCount,
      },
    };
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=900, stale-while-revalidate=300",
      },
    });
  }

  try {
    // 1. Query /v4/sports/upcoming/odds (broad active slate across all leagues) + basketball_nba in parallel
    const [upcomingRes, nbaRes] = await Promise.all([
      fetchOddsSportEndpoint("upcoming", oddsApiKey),
      fetchOddsSportEndpoint("basketball_nba", oddsApiKey),
    ]);

    let lastHttpStatus = upcomingRes.httpStatus;
    let remainingQuota = nbaRes.remainingQuota ?? upcomingRes.remainingQuota;
    let errorDetail = upcomingRes.errorDetail ?? nbaRes.errorDetail;

    const eventMap = new Map<string, TheOddsApiEvent>();
    for (const ev of [...upcomingRes.events, ...nbaRes.events]) {
      if (!inferSportFromKey(ev.sport_key)) continue;
      eventMap.set(ev.id, ev);
    }

    // 2. If upcoming returned few football matches (< 4), also query key top football leagues
    const currentFootballCount = Array.from(eventMap.values()).filter((e) =>
      e.sport_key.startsWith("soccer_")
    ).length;

    if (currentFootballCount < 4 && upcomingRes.httpStatus !== 401 && upcomingRes.httpStatus !== 429) {
      const extraKeys = SECONDARY_SPORT_KEYS.filter((k) => k !== "basketball_nba");
      const extraResults = await Promise.all(
        extraKeys.map((k) => fetchOddsSportEndpoint(k, oddsApiKey))
      );
      for (const r of extraResults) {
        if (r.remainingQuota) remainingQuota = r.remainingQuota;
        for (const ev of r.events) {
          if (inferSportFromKey(ev.sport_key)) {
            eventMap.set(ev.id, ev);
          }
        }
      }
    }

    const allSupportedEvents = Array.from(eventMap.values());

    // Filter to Peru today first; if < 3 remain today in Peru, automatically include next 24h (up to 36h fallback if very sparse)
    const todayEvents = allSupportedEvents.filter(
      (ev) =>
        getDateKeyInTimezone(new Date(ev.commence_time), tzParam) === todayLima &&
        new Date(ev.commence_time).getTime() >= now.getTime() - 2 * 60 * 60 * 1000
    );

    let windowExtended24h = false;
    let selectedEvents = todayEvents;

    if (todayEvents.length < 3) {
      const next24hEvents = allSupportedEvents.filter((ev) =>
        isWithinPeruWindow(ev.commence_time, now, 24, todayLima, tzParam)
      );
      if (next24hEvents.length > todayEvents.length) {
        windowExtended24h = true;
        selectedEvents = next24hEvents;
      } else if (next24hEvents.length === 0 && allSupportedEvents.length > 0) {
        // Last-resort upcoming window (up to 48h) so board isn't empty on off-days
        windowExtended24h = true;
        selectedEvents = allSupportedEvents
          .filter((ev) => isWithinPeruWindow(ev.commence_time, now, 48, todayLima, tzParam))
          .slice(0, 20);
      }
    }

    selectedEvents.sort(
      (a, b) => new Date(a.commence_time).getTime() - new Date(b.commence_time).getTime()
    );

    const oddsByMatch: Record<string, BetanoOddsEntry> = {};
    const oddsEntries: BetanoOddsEntry[] = [];
    let betanoCount = 0;
    let referenceCount = 0;

    for (const event of selectedEvents) {
      const sport = inferSportFromKey(event.sport_key);
      if (!sport) continue;

      const betanoBook = event.bookmakers.find(
        (b) =>
          b.key.toLowerCase() === "betano" ||
          b.title.toLowerCase().includes("betano")
      );

      const matchId = `odds-${event.id}`;
      const normKey = `${normalizeTeamName(event.home_team)}__${normalizeTeamName(event.away_team)}`;

      let entry: BetanoOddsEntry;

      if (betanoBook) {
        const outcomes = mapSingleBookmakerOutcomes(
          matchId,
          event,
          betanoBook,
          "betano",
          "Betano"
        );
        if (outcomes.length > 0) {
          betanoCount += 1;
          entry = {
            matchId,
            homeTeam: event.home_team,
            awayTeam: event.away_team,
            availableOnBetano: true,
            oddsSource: "betano",
            bookmakerLabel: "Betano",
            lastUpdated: betanoBook.last_update || updatedAt,
            outcomes,
            sport,
            league: inferLeagueName(event),
            leagueCountry: sport === "basketball" ? "EE. UU." : "Internacional",
            commenceTime: event.commence_time,
          };
        } else {
          const consensus = buildConsensusReferenceOutcomes(
            matchId,
            event,
            event.bookmakers
          );
          if (consensus.outcomes.length > 0) referenceCount += 1;
          entry = {
            matchId,
            homeTeam: event.home_team,
            awayTeam: event.away_team,
            availableOnBetano: false,
            oddsSource: consensus.outcomes.length > 0 ? "reference" : "none",
            bookmakerLabel: consensus.bookmakerLabel,
            lastUpdated: consensus.lastUpdated,
            outcomes: consensus.outcomes,
            sport,
            league: inferLeagueName(event),
            leagueCountry: sport === "basketball" ? "EE. UU." : "Internacional",
            commenceTime: event.commence_time,
          };
        }
      } else {
        const consensus = buildConsensusReferenceOutcomes(
          matchId,
          event,
          event.bookmakers
        );
        if (consensus.outcomes.length > 0) referenceCount += 1;
        entry = {
          matchId,
          homeTeam: event.home_team,
          awayTeam: event.away_team,
          availableOnBetano: false,
          oddsSource: consensus.outcomes.length > 0 ? "reference" : "none",
          bookmakerLabel: consensus.bookmakerLabel,
          lastUpdated: consensus.lastUpdated,
          outcomes: consensus.outcomes,
          sport,
          league: inferLeagueName(event),
          leagueCountry: sport === "basketball" ? "EE. UU." : "Internacional",
          commenceTime: event.commence_time,
        };
      }

      if (entry.outcomes.length > 0) {
        oddsEntries.push(entry);
        oddsByMatch[matchId] = entry;
        oddsByMatch[normKey] = entry;
      }
    }

    const todayCount = oddsEntries.filter(
      (e) =>
        e.commenceTime && getPeruDayLabel(e.commenceTime, todayLima, tzParam) === "Hoy"
    ).length;
    const tomorrowCount = oddsEntries.length - todayCount;

    // Clear errorDetail if we successfully fetched events from at least one endpoint
    if (oddsEntries.length > 0) {
      errorDetail = undefined;
      lastHttpStatus = 200;
    }

    const payload: OddsApiResponse = {
      source: "live",
      bookmaker: "betano",
      date: todayLima,
      tomorrowDate: tomorrowLima,
      timezone: tzParam,
      updatedAt,
      oddsByMatch,
      oddsEntries,
      notice:
        oddsEntries.length === 0
          ? errorDetail || "The Odds API no devolvió partidos activos en las próximas 24h."
          : undefined,
      diagnostics: {
        provider: "the-odds-api",
        status: oddsEntries.length > 0 ? "ok" : errorDetail ? "error" : "partial",
        httpStatus: lastHttpStatus,
        errorDetail,
        remainingQuota,
        windowExtended24h,
        todayCount,
        tomorrowCount,
        betanoCount,
        referenceCount,
      },
    };

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=900, stale-while-revalidate=300",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error de conexión";
    const payload: OddsApiResponse = {
      source: "live",
      bookmaker: "betano",
      date: todayLima,
      tomorrowDate: tomorrowLima,
      timezone: tzParam,
      updatedAt,
      oddsByMatch: {},
      oddsEntries: [],
      notice: `Error consultando The Odds API: ${message}`,
      diagnostics: {
        provider: "the-odds-api",
        status: "error",
        errorDetail: message,
        betanoCount: 0,
        referenceCount: 0,
      },
    };
    return NextResponse.json(payload);
  }
}
