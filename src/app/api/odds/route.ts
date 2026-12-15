import { NextRequest, NextResponse } from "next/server";
import {
  DEFAULT_TIMEZONE,
  getDateKeyInTimezone,
  getPeruDayLabel,
  getSportPriorityRank,
  getTomorrowDateKeyInTimezone,
  isUpcomingWithinHours,
  normalizeTeamName,
  PRE_MATCH_CUTOFF_MS,
} from "@/lib/formatters";
import { getMockBetanoOdds } from "@/lib/mockData";
import type {
  BetanoOddsEntry,
  BetanoOutcome,
  MarketType,
  OddsApiResponse,
  SportType,
} from "@/types/betting";

export const dynamic = "force-dynamic";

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

interface TheOddsApiSport {
  key: string;
  group: string;
  title: string;
  active: boolean;
}

// Explicit mapping from API-Football league/cup names to The Odds API sport keys
const COMPETITION_TO_ODDS_KEY: Record<string, string> = {
  "copa del rey": "soccer_spain_copa_del_rey",
  "coppa italia": "soccer_italy_coppa_italia",
  "fa cup": "soccer_fa_cup",
  "efl cup": "soccer_england_efl_cup",
  "league cup": "soccer_england_efl_cup",
  "carabao cup": "soccer_england_efl_cup",
  "dfb pokal": "soccer_germany_dfb_pokal",
  "coupe de france": "soccer_france_coupe_de_france",
  "la liga": "soccer_spain_la_liga",
  "laliga": "soccer_spain_la_liga",
  "premier league": "soccer_epl",
  "serie a": "soccer_italy_serie_a",
  "bundesliga": "soccer_germany_bundesliga",
  "ligue 1": "soccer_france_ligue_one",
  "uefa champions league": "soccer_uefa_champs_league",
  "champions league": "soccer_uefa_champs_league",
  "uefa europa league": "soccer_uefa_europa_league",
  "uefa europa conference league": "soccer_uefa_europa_conference_league",
  "copa libertadores": "soccer_conmebol_copa_libertadores",
  "conmebol libertadores": "soccer_conmebol_copa_libertadores",
  "copa sudamericana": "soccer_conmebol_copa_sudamericana",
  "brasileirao": "soccer_brazil_campeonato",
  "serie a brazil": "soccer_brazil_campeonato",
  "liga profesional argentina": "soccer_argentina_primera_division",
  "nba": "basketball_nba",
};

const PRIORITY_CUP_AND_LEAGUE_KEYS = [
  "soccer_spain_copa_del_rey",
  "soccer_italy_coppa_italia",
  "soccer_fa_cup",
  "soccer_england_efl_cup",
  "soccer_germany_dfb_pokal",
  "soccer_france_coupe_de_france",
  "soccer_epl",
  "soccer_spain_la_liga",
  "soccer_italy_serie_a",
  "soccer_germany_bundesliga",
  "soccer_france_ligue_one",
  "soccer_uefa_champs_league",
  "soccer_uefa_europa_league",
  "soccer_conmebol_copa_libertadores",
];

async function fetchActiveOddsSports(
  oddsApiKey: string,
  forceRefresh = false
): Promise<TheOddsApiSport[]> {
  try {
    // /v4/sports costs 0 quota credits on The Odds API and tells us which cups/leagues are active right now
    const url = new URL("https://api.the-odds-api.com/v4/sports/");
    url.searchParams.set("apiKey", oddsApiKey);
    const res = await fetch(
      url.toString(),
      forceRefresh ? { cache: "no-store" } : { next: { revalidate: 900 } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as TheOddsApiSport[];
    return Array.isArray(data) ? data.filter((s) => s.active) : [];
  } catch {
    return [];
  }
}

function inferSportFromKey(sportKey: string): SportType {
  if (sportKey.startsWith("soccer_")) return "football";
  if (sportKey.startsWith("basketball_")) return "basketball";
  return "other";
}

function getOddsLeaguePriority(sportKey: string): number {
  if (
    [
      "soccer_uefa_champs_league",
      "soccer_uefa_europa_league",
      "soccer_conmebol_copa_libertadores",
      "soccer_epl",
      "soccer_spain_la_liga",
      "soccer_italy_serie_a",
      "soccer_germany_bundesliga",
      "soccer_france_ligue_one",
    ].includes(sportKey)
  ) {
    return 1;
  }
  if (
    sportKey.includes("copa") ||
    sportKey.includes("cup") ||
    sportKey.includes("pokal") ||
    sportKey.includes("coupe") ||
    sportKey.includes("brazil") ||
    sportKey.includes("argentina") ||
    sportKey.includes("peru")
  ) {
    return 2;
  }
  if (sportKey.startsWith("soccer_")) return 3;
  if (sportKey === "basketball_nba") return 10;
  if (sportKey.startsWith("basketball_")) return 12;
  return 20;
}

function inferLeagueName(event: TheOddsApiEvent): string {
  if (event.sport_title) return event.sport_title;
  const key = event.sport_key;
  if (key === "basketball_nba") return "NBA";
  if (key === "soccer_spain_copa_del_rey") return "Copa del Rey";
  if (key === "soccer_italy_coppa_italia") return "Coppa Italia";
  if (key === "soccer_fa_cup") return "FA Cup";
  if (key === "soccer_england_efl_cup") return "EFL Cup";
  if (key === "soccer_germany_dfb_pokal") return "DFB Pokal";
  if (key === "soccer_epl") return "Premier League";
  if (key === "soccer_spain_la_liga") return "LaLiga";
  if (key === "soccer_italy_serie_a") return "Serie A";
  if (key === "soccer_germany_bundesliga") return "Bundesliga";
  if (key === "soccer_france_ligue_one") return "Ligue 1";
  if (key === "soccer_uefa_champs_league") return "UEFA Champions League";
  return key
    .replace(/^(soccer|basketball|icehockey|americanfootball|baseball|tennis)_/, "")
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
  const sport = inferSportFromKey(event.sport_key);
  const isBasketball = sport === "basketball";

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
            : sport === "football"
              ? `${o.name} gana`
              : `${o.name} ML`;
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
          category: "principal",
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
        const unit = isBasketball ? "pts" : sport === "football" ? "goles" : "pts";

        outcomes.push({
          selectionId: `${matchId}:totals:${side}:${point}`,
          matchId,
          marketType,
          category: "goals_btts",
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
          category: "principal",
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
 * Computes consensus average reference odds across available bookmakers (eu/us/uk)
 * for h2h, totals (modal line), and spreads (modal line) when Betano is not present.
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

  if (validBooks.length === 1) {
    return {
      outcomes: mapSingleBookmakerOutcomes(matchId, event, validBooks[0], "reference", label),
      bookmakerLabel: label,
      lastUpdated,
    };
  }

  const normHome = normalizeTeamName(event.home_team);
  const normAway = normalizeTeamName(event.away_team);
  const sport = inferSportFromKey(event.sport_key);
  const isBasketball = sport === "basketball";
  const outcomes: BetanoOutcome[] = [];

  const avg = (arr: number[]) =>
    arr.length > 0 ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(2)) : 0;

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

  if (h2hBuckets.home.length > 0) {
    outcomes.push({
      selectionId: `${matchId}:h2h:home`,
      matchId,
      marketType: "h2h",
      category: "principal",
      label: sport === "football" ? `${event.home_team} gana` : `${event.home_team} ML`,
      shortLabel: `1 · ${event.home_team.slice(0, 12)}`,
      side: "home",
      odds: avg(h2hBuckets.home),
      bookmaker: "consensus",
      oddsSource: "reference",
      bookmakerLabel: label,
    });
  }
  if (h2hBuckets.draw.length > 0 && sport === "football") {
    outcomes.push({
      selectionId: `${matchId}:h2h:draw`,
      matchId,
      marketType: "h2h",
      category: "principal",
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
      category: "principal",
      label: sport === "football" ? `${event.away_team} gana` : `${event.away_team} ML`,
      shortLabel: `2 · ${event.away_team.slice(0, 12)}`,
      side: "away",
      odds: avg(h2hBuckets.away),
      bookmaker: "consensus",
      oddsSource: "reference",
      bookmakerLabel: label,
    });
  }

  // 2. Totals consensus on modal line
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

  let bestTotalLine: number | null = null;
  let bestTotalCount = 0;
  for (const [line, bucket] of totalsByLine.entries()) {
    const count = bucket.over.length + bucket.under.length;
    if (count > bestTotalCount && bucket.over.length > 0 && bucket.under.length > 0) {
      bestTotalLine = line;
      bestTotalCount = count;
    }
  }

  if (bestTotalLine !== null) {
    const bucket = totalsByLine.get(bestTotalLine)!;
    const unit = isBasketball ? "pts" : sport === "football" ? "goles" : "pts";
    outcomes.push(
      {
        selectionId: `${matchId}:totals:over:${bestTotalLine}`,
        matchId,
        marketType: "totals",
        category: "goals_btts",
        label: `Más de ${bestTotalLine} ${unit}`,
        shortLabel: `Over ${bestTotalLine}`,
        side: "over",
        point: bestTotalLine,
        odds: avg(bucket.over),
        bookmaker: "consensus",
        oddsSource: "reference",
        bookmakerLabel: label,
      },
      {
        selectionId: `${matchId}:totals:under:${bestTotalLine}`,
        matchId,
        marketType: "totals",
        category: "goals_btts",
        label: `Menos de ${bestTotalLine} ${unit}`,
        shortLabel: `Under ${bestTotalLine}`,
        side: "under",
        point: bestTotalLine,
        odds: avg(bucket.under),
        bookmaker: "consensus",
        oddsSource: "reference",
        bookmakerLabel: label,
      }
    );
  }

  // 3. Spreads consensus on modal home spread line (especially valuable for NBA)
  const spreadsByHomeLine = new Map<number, { home: number[]; away: number[] }>();
  for (const book of validBooks) {
    const spreadsMarket = book.markets.find((m) => m.key === "spreads");
    if (!spreadsMarket) continue;
    let homePrice = 0;
    let awayPrice = 0;
    let homePoint: number | null = null;
    for (const o of spreadsMarket.outcomes) {
      if (typeof o.price !== "number" || o.price <= 1.01 || typeof o.point !== "number") continue;
      const normName = normalizeTeamName(o.name);
      if (normName === normHome) {
        homePrice = o.price;
        homePoint = o.point;
      } else if (normName === normAway) {
        awayPrice = o.price;
      }
    }
    if (homePoint !== null && homePrice > 1.01 && awayPrice > 1.01) {
      const bucket = spreadsByHomeLine.get(homePoint) ?? { home: [], away: [] };
      bucket.home.push(homePrice);
      bucket.away.push(awayPrice);
      spreadsByHomeLine.set(homePoint, bucket);
    }
  }

  let bestSpreadPoint: number | null = null;
  let bestSpreadCount = 0;
  for (const [pt, bucket] of spreadsByHomeLine.entries()) {
    const count = bucket.home.length;
    if (count > bestSpreadCount) {
      bestSpreadPoint = pt;
      bestSpreadCount = count;
    }
  }

  if (bestSpreadPoint !== null) {
    const bucket = spreadsByHomeLine.get(bestSpreadPoint)!;
    const awayPoint = Number((-bestSpreadPoint).toFixed(1));
    const fmtHome = bestSpreadPoint > 0 ? `+${bestSpreadPoint}` : String(bestSpreadPoint);
    const fmtAway = awayPoint > 0 ? `+${awayPoint}` : String(awayPoint);
    outcomes.push(
      {
        selectionId: `${matchId}:spreads:home:${fmtHome}`,
        matchId,
        marketType: "spreads",
        category: "principal",
        label: `${event.home_team} ${fmtHome}`,
        shortLabel: `${event.home_team.slice(0, 10)} ${fmtHome}`,
        side: "home",
        point: bestSpreadPoint,
        odds: avg(bucket.home),
        bookmaker: "consensus",
        oddsSource: "reference",
        bookmakerLabel: label,
      },
      {
        selectionId: `${matchId}:spreads:away:${fmtAway}`,
        matchId,
        marketType: "spreads",
        category: "principal",
        label: `${event.away_team} ${fmtAway}`,
        shortLabel: `${event.away_team.slice(0, 10)} ${fmtAway}`,
        side: "away",
        point: awayPoint,
        odds: avg(bucket.away),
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
  oddsApiKey: string,
  markets = "h2h,totals",
  forceRefresh = false
): Promise<{
  events: TheOddsApiEvent[];
  httpStatus: number;
  remainingQuota?: string;
  errorDetail?: string;
}> {
  const url = new URL(`https://api.the-odds-api.com/v4/sports/${sportKey}/odds/`);
  url.searchParams.set("apiKey", oddsApiKey);
  url.searchParams.set("regions", "eu,us,uk");
  url.searchParams.set("markets", markets);
  url.searchParams.set("oddsFormat", "decimal");

  const res = await fetch(
    url.toString(),
    forceRefresh ? { cache: "no-store" } : { next: { revalidate: 900 } }
  );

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
  const nowMs = now.getTime();
  const tzParam = request.nextUrl.searchParams.get("tz") || DEFAULT_TIMEZONE;
  const forceRefresh = request.nextUrl.searchParams.get("force") === "1";
  const cacheControlHeader = forceRefresh
    ? "no-store, max-age=0"
    : "public, s-maxage=900, stale-while-revalidate=300";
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
        "Cache-Control": cacheControlHeader,
      },
    });
  }

  try {
    const requestedLeaguesParam = request.nextUrl.searchParams.get("leagues") || "";
    const requestedLeagues = requestedLeaguesParam
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    // Priority 1 & 3 via /upcoming + Priority 2 NBA + 0-credit /v4/sports active list
    const [upcomingRes, nbaRes, activeSports] = await Promise.all([
      fetchOddsSportEndpoint("upcoming", oddsApiKey, "h2h,totals", forceRefresh),
      fetchOddsSportEndpoint("basketball_nba", oddsApiKey, "h2h,spreads,totals", forceRefresh),
      fetchActiveOddsSports(oddsApiKey, forceRefresh),
    ]);

    let lastHttpStatus = upcomingRes.httpStatus;
    let remainingQuota = nbaRes.remainingQuota ?? upcomingRes.remainingQuota;
    let errorDetail = upcomingRes.errorDetail ?? nbaRes.errorDetail;

    const eventMap = new Map<string, TheOddsApiEvent>();
    for (const ev of upcomingRes.events) {
      eventMap.set(ev.id, ev);
    }
    for (const ev of nbaRes.events) {
      eventMap.set(ev.id, ev);
    }

    const activeSportKeySet = new Set(activeSports.map((s) => s.key));
    const alreadyCoveredKeys = new Set(
      Array.from(eventMap.values()).map((ev) => ev.sport_key)
    );

    // Dynamically match requested leagues (e.g. Copa del Rey, Coppa Italia) against explicit map + /v4/sports
    const candidateExtraKeys: string[] = [];
    const pushExtraKey = (key: string) => {
      if (!key.startsWith("soccer_")) return;
      if (alreadyCoveredKeys.has(key) || candidateExtraKeys.includes(key)) return;
      if (activeSportKeySet.size > 0 && !activeSportKeySet.has(key)) return;
      candidateExtraKeys.push(key);
    };

    for (const lgName of requestedLeagues) {
      const mapped = COMPETITION_TO_ODDS_KEY[lgName];
      if (mapped) {
        pushExtraKey(mapped);
        continue;
      }
      // Dynamic title match against /v4/sports active soccer competitions
      const dynamicMatch = activeSports.find(
        (s) =>
          s.key.startsWith("soccer_") &&
          (s.title.toLowerCase().includes(lgName) || lgName.includes(s.title.toLowerCase()))
      );
      if (dynamicMatch) {
        pushExtraKey(dynamicMatch.key);
      }
    }

    // Also include active priority domestic cups & top leagues not yet in /upcoming
    for (const key of PRIORITY_CUP_AND_LEAGUE_KEYS) {
      pushExtraKey(key);
    }

    // Query up to 4 active missing football competitions (cups/leagues) while protecting credits
    const keysToQuery = candidateExtraKeys.slice(0, 4);
    if (
      keysToQuery.length > 0 &&
      upcomingRes.httpStatus !== 401 &&
      upcomingRes.httpStatus !== 429
    ) {
      const extraResults = await Promise.all(
        keysToQuery.map((k) =>
          fetchOddsSportEndpoint(k, oddsApiKey, "h2h,totals", forceRefresh)
        )
      );
      for (const r of extraResults) {
        if (r.remainingQuota) remainingQuota = r.remainingQuota;
        for (const ev of r.events) {
          eventMap.set(ev.id, ev);
        }
      }
    }

    const allEvents = Array.from(eventMap.values());

    // Strict pre-match cutoff: exclude any event already started or starting in <= 5 minutes
    const cutoffMs = nowMs + PRE_MATCH_CUTOFF_MS;
    const upcomingPreMatchEvents = allEvents.filter((ev) => {
      const kickoffMs = new Date(ev.commence_time).getTime();
      return !Number.isNaN(kickoffMs) && kickoffMs > cutoffMs;
    });

    // Priority filter: keep upcoming today in America/Lima; if < 4 Football+NBA remain today, expand to next 24h
    const todayPrimaryEvents = upcomingPreMatchEvents.filter((ev) => {
      const sport = inferSportFromKey(ev.sport_key);
      return (
        (sport === "football" || sport === "basketball") &&
        getDateKeyInTimezone(new Date(ev.commence_time), tzParam) === todayLima
      );
    });

    const todayAllEvents = upcomingPreMatchEvents.filter(
      (ev) => getDateKeyInTimezone(new Date(ev.commence_time), tzParam) === todayLima
    );

    let windowExtended24h = false;
    let selectedEvents = todayAllEvents;

    if (todayPrimaryEvents.length < 4 || todayAllEvents.length < 4) {
      const next24hEvents = upcomingPreMatchEvents.filter((ev) =>
        isUpcomingWithinHours(ev.commence_time, nowMs, 24)
      );
      if (next24hEvents.length > todayAllEvents.length) {
        windowExtended24h = true;
        selectedEvents = next24hEvents;
      } else if (next24hEvents.length < 4 && upcomingPreMatchEvents.length > next24hEvents.length) {
        windowExtended24h = true;
        selectedEvents = upcomingPreMatchEvents
          .filter((ev) => isUpcomingWithinHours(ev.commence_time, nowMs, 48))
          .slice(0, 24);
      }
    }

    // Strict sport priority: 1. Football -> 2. Basketball (NBA) -> 3. Other, then league priority, then kickoff
    selectedEvents.sort((a, b) => {
      const sportDiff =
        getSportPriorityRank(inferSportFromKey(a.sport_key)) -
        getSportPriorityRank(inferSportFromKey(b.sport_key));
      if (sportDiff !== 0) return sportDiff;
      const prioDiff = getOddsLeaguePriority(a.sport_key) - getOddsLeaguePriority(b.sport_key);
      if (prioDiff !== 0) return prioDiff;
      return new Date(a.commence_time).getTime() - new Date(b.commence_time).getTime();
    });

    const oddsByMatch: Record<string, BetanoOddsEntry> = {};
    const oddsEntries: BetanoOddsEntry[] = [];
    let betanoCount = 0;
    let referenceCount = 0;

    for (const event of selectedEvents) {
      const sport = inferSportFromKey(event.sport_key);
      const leaguePriority = getOddsLeaguePriority(event.sport_key);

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
            leaguePriority,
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
            leaguePriority,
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
          leaguePriority,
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
        "Cache-Control": cacheControlHeader,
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
