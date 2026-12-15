import { NextRequest, NextResponse } from "next/server";
import {
  DEFAULT_TIMEZONE,
  getDateKeyInTimezone,
  getPeruDayLabel,
  getTomorrowDateKeyInTimezone,
  isMatchUpcomingPreMatch,
  isUpcomingWithinHours,
} from "@/lib/formatters";
import { getMockMatchesForDate } from "@/lib/mockData";
import type {
  BetanoOutcome,
  FormResult,
  MatchItem,
  MatchesApiResponse,
  MatchStatus,
} from "@/types/betting";

export const dynamic = "force-dynamic";

interface ApiFootballFixture {
  fixture: {
    id: number;
    date: string;
    status: { short: string };
  };
  league: {
    id: number;
    name: string;
    country: string;
  };
  teams: {
    home: { id: number; name: string };
    away: { id: number; name: string };
  };
}

interface ApiFootballResponse {
  response?: ApiFootballFixture[];
  errors?: Record<string, string> | string[];
}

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

interface ApiFootballOddsResponse {
  response?: Array<{
    fixture: { id: number };
    bookmakers: ApiFootballOddBookmaker[];
  }>;
}

// Strict Football priority ranking (Tier 1: Top Europe + International, Tier 2: Cups + LatAm)
const LEAGUE_PRIORITY_RANK: Record<number, number> = {
  2: 1,   // UEFA Champions League
  3: 1,   // UEFA Europa League
  848: 2, // UEFA Conference League
  13: 1,  // Copa Libertadores
  11: 2,  // Copa Sudamericana
  140: 1, // LaLiga
  39: 1,  // Premier League
  135: 1, // Serie A
  78: 1,  // Bundesliga
  61: 1,  // Ligue 1
  281: 2, // Liga 1 Peru
  71: 2,  // Brasileirao Serie A
  128: 2, // Liga Profesional Argentina
  143: 2, // Copa del Rey
  137: 2, // Coppa Italia
  45: 2,  // FA Cup
  48: 2,  // EFL Cup
  81: 3,  // DFB Pokal
  66: 3,  // Coupe de France
  88: 3,  // Eredivisie
  94: 3,  // Primeira Liga
  262: 3, // Liga MX
  253: 3, // MLS
};

function getLeaguePriority(leagueId: number): number {
  return LEAGUE_PRIORITY_RANK[leagueId] ?? 5;
}

function mapFixtureStatus(shortCode: string): MatchStatus {
  const code = shortCode.toUpperCase();
  if (["1H", "HT", "2H", "ET", "P", "LIVE", "BT", "INT"].includes(code)) return "live";
  if (["FT", "AET", "PEN", "PST", "CANC", "ABD", "AWD", "WO", "SUSP"].includes(code)) {
    return "finished";
  }
  return "scheduled";
}

function buildBaselineFootballStats(seed: number) {
  const hash = (offset: number) => {
    const x = Math.sin(seed * 9301 + offset * 49297) * 233280;
    return x - Math.floor(x);
  };

  const makeForm = (baseOffset: number): FormResult[] =>
    Array.from({ length: 5 }, (_, idx) => {
      const r = hash(baseOffset + idx);
      return r > 0.45 ? "W" : r > 0.22 ? "D" : "L";
    });

  const homeScored = Number((1.25 + hash(10) * 1.1).toFixed(2));
  const homeConceded = Number((0.75 + hash(11) * 0.85).toFixed(2));
  const awayScored = Number((1.05 + hash(12) * 1.0).toFixed(2));
  const awayConceded = Number((0.9 + hash(13) * 0.95).toFixed(2));

  const homeWins = Math.round(hash(20) * 3) + 1;
  const draws = Math.round(hash(21) * 2);
  const awayWins = Math.max(0, 5 - homeWins - draws);

  return {
    home: {
      last5: makeForm(1),
      venueWinRate: Number((0.48 + hash(30) * 0.34).toFixed(2)),
      avgScored: homeScored,
      avgConceded: homeConceded,
      powerIndex: Math.round(70 + hash(31) * 20),
      avgCornersFor: Number((4.6 + hash(40) * 2.4).toFixed(1)),
      avgCornersAgainst: Number((3.6 + hash(41) * 1.9).toFixed(1)),
      avgCards: Number((1.7 + hash(42) * 1.2).toFixed(1)),
      avgShotsOnTargetFor: Number((3.9 + hash(43) * 2.2).toFixed(1)),
      avgShotsOnTargetAgainst: Number((3.0 + hash(44) * 1.7).toFixed(1)),
    },
    away: {
      last5: makeForm(6),
      venueWinRate: Number((0.28 + hash(32) * 0.34).toFixed(2)),
      avgScored: awayScored,
      avgConceded: awayConceded,
      powerIndex: Math.round(66 + hash(33) * 20),
      avgCornersFor: Number((3.9 + hash(45) * 2.1).toFixed(1)),
      avgCornersAgainst: Number((4.2 + hash(46) * 2.0).toFixed(1)),
      avgCards: Number((1.9 + hash(47) * 1.3).toFixed(1)),
      avgShotsOnTargetFor: Number((3.3 + hash(48) * 1.9).toFixed(1)),
      avgShotsOnTargetAgainst: Number((3.6 + hash(49) * 1.8).toFixed(1)),
    },
    h2h: {
      homeWins,
      draws,
      awayWins,
      avgTotal: Number(((homeScored + awayScored) * 0.95).toFixed(1)),
      sampleSize: 5,
    },
  };
}

function extractApiFootballError(errors: ApiFootballResponse["errors"]): string | undefined {
  if (!errors) return undefined;
  if (Array.isArray(errors)) {
    return errors.length > 0 ? errors.join("; ") : undefined;
  }
  const vals = Object.values(errors).filter(Boolean);
  return vals.length > 0 ? vals.join("; ") : undefined;
}

async function fetchApiFootballDate(
  dateKey: string,
  timeZone: string,
  apiKey: string,
  forceRefresh = false
): Promise<{
  fixtures: ApiFootballFixture[];
  httpStatus: number;
  errorDetail?: string;
}> {
  const url = new URL("https://v3.football.api-sports.io/fixtures");
  url.searchParams.set("date", dateKey);
  url.searchParams.set("timezone", timeZone);

  const fetchOpts: RequestInit = forceRefresh
    ? { headers: { "x-apisports-key": apiKey }, cache: "no-store" }
    : { headers: { "x-apisports-key": apiKey }, next: { revalidate: 900 } };

  const res = await fetch(url.toString(), fetchOpts);

  if (!res.ok) {
    return {
      fixtures: [],
      httpStatus: res.status,
      errorDetail: `API-Football HTTP ${res.status}`,
    };
  }

  const data = (await res.json()) as ApiFootballResponse;
  const errMsg = extractApiFootballError(data.errors);
  return {
    fixtures: Array.isArray(data.response) ? data.response : [],
    httpStatus: res.status,
    errorDetail: errMsg,
  };
}

/**
 * Fetches additional real odds (BTTS, Double Chance, Goals +1.5/-3.5, Corners, Cards)
 * from API-Football for a single top fixture.
 */
async function fetchFixtureExtraOdds(
  fixture: ApiFootballFixture,
  apiKey: string,
  forceRefresh = false
): Promise<BetanoOutcome[]> {
  try {
    const url = new URL("https://v3.football.api-sports.io/odds");
    url.searchParams.set("fixture", String(fixture.fixture.id));

    const fetchOpts: RequestInit = forceRefresh
      ? { headers: { "x-apisports-key": apiKey }, cache: "no-store" }
      : { headers: { "x-apisports-key": apiKey }, next: { revalidate: 900 } };

    const res = await fetch(url.toString(), fetchOpts);

    if (!res.ok) return [];
    const data = (await res.json()) as ApiFootballOddsResponse;
    const bookmakers = data.response?.[0]?.bookmakers ?? [];
    if (bookmakers.length === 0) return [];

    // Prioritize Betano if present in API-Football odds, else pick first comprehensive bookmaker
    const betanoBook = bookmakers.find((b) => b.name.toLowerCase().includes("betano"));
    const selectedBook = betanoBook ?? bookmakers[0];
    const isBetano = Boolean(betanoBook);
    const oddsSource: "betano" | "reference" = isBetano ? "betano" : "reference";
    const bookmakerLabel = isBetano ? "Betano" : `Ref. ${selectedBook.name}`;
    const matchId = `fb-${fixture.fixture.id}`;

    const outcomes: BetanoOutcome[] = [];

    for (const bet of selectedBook.bets) {
      const lowerName = bet.name.toLowerCase();

      // 1. Both Teams Score (BTTS)
      if (bet.id === 8 || lowerName.includes("both teams score")) {
        for (const v of bet.values) {
          const odd = Number(v.odd);
          if (!Number.isFinite(odd) || odd <= 1.05) continue;
          const isYes = v.value.toLowerCase() === "yes";
          const isNo = v.value.toLowerCase() === "no";
          if (!isYes && !isNo) continue;

          outcomes.push({
            selectionId: `${matchId}:btts:${isYes ? "yes" : "no"}`,
            matchId,
            marketType: "btts",
            category: "goals_btts",
            label: isYes ? "Ambos Anotan — Sí" : "Ambos Anotan — No",
            shortLabel: isYes ? "BTTS Sí" : "BTTS No",
            side: isYes ? "yes" : "no",
            odds: Number(odd.toFixed(2)),
            bookmaker: selectedBook.name.toLowerCase(),
            oddsSource,
            bookmakerLabel,
          });
        }
      }

      // 2. Double Chance (1X, X2, 12)
      if (bet.id === 12 || lowerName === "double chance") {
        for (const v of bet.values) {
          const odd = Number(v.odd);
          if (!Number.isFinite(odd) || odd <= 1.05) continue;
          const val = v.value.toLowerCase();
          if (val.includes("home/draw") || val === "1x") {
            outcomes.push({
              selectionId: `${matchId}:double_chance:1x`,
              matchId,
              marketType: "double_chance",
              category: "principal",
              label: `Doble Op. 1X (${fixture.teams.home.name} o Empate)`,
              shortLabel: "1X",
              side: "1x",
              odds: Number(odd.toFixed(2)),
              bookmaker: selectedBook.name.toLowerCase(),
              oddsSource,
              bookmakerLabel,
            });
          } else if (val.includes("draw/away") || val === "x2") {
            outcomes.push({
              selectionId: `${matchId}:double_chance:x2`,
              matchId,
              marketType: "double_chance",
              category: "principal",
              label: `Doble Op. X2 (Empate o ${fixture.teams.away.name})`,
              shortLabel: "X2",
              side: "x2",
              odds: Number(odd.toFixed(2)),
              bookmaker: selectedBook.name.toLowerCase(),
              oddsSource,
              bookmakerLabel,
            });
          } else if (val.includes("home/away") || val === "12") {
            outcomes.push({
              selectionId: `${matchId}:double_chance:12`,
              matchId,
              marketType: "double_chance",
              category: "principal",
              label: "Doble Op. 12 (Sin Empate)",
              shortLabel: "12",
              side: "12",
              odds: Number(odd.toFixed(2)),
              bookmaker: selectedBook.name.toLowerCase(),
              oddsSource,
              bookmakerLabel,
            });
          }
        }
      }

      // 3. Goals Over/Under (+1.5, +2.5, -3.5)
      if (bet.id === 5 || lowerName === "goals over/under") {
        for (const v of bet.values) {
          const odd = Number(v.odd);
          if (!Number.isFinite(odd) || odd <= 1.05) continue;
          const m = v.value.match(/^(Over|Under)\s+([0-9.]+)$/i);
          if (!m) continue;
          const side = m[1].toLowerCase() === "over" ? "over" : "under";
          const point = Number(m[2]);
          if (point !== 1.5 && point !== 2.5 && point !== 3.5) continue;

          outcomes.push({
            selectionId: `${matchId}:totals:${side}:${point}`,
            matchId,
            marketType: "totals",
            category: "goals_btts",
            label: `${side === "over" ? "Más" : "Menos"} de ${point} goles`,
            shortLabel: `${side === "over" ? "Over" : "Under"} ${point}`,
            side,
            point,
            odds: Number(odd.toFixed(2)),
            bookmaker: selectedBook.name.toLowerCase(),
            oddsSource,
            bookmakerLabel,
          });
        }
      }

      // 4. Corners Over/Under (+8.5, +9.5)
      if (bet.id === 45 || lowerName.includes("corners over")) {
        for (const v of bet.values) {
          const odd = Number(v.odd);
          if (!Number.isFinite(odd) || odd <= 1.05) continue;
          const m = v.value.match(/^(Over|Under)\s+([0-9.]+)$/i);
          if (!m) continue;
          const side = m[1].toLowerCase() === "over" ? "over" : "under";
          const point = Number(m[2]);
          if (point !== 8.5 && point !== 9.5 && point !== 10.5) continue;

          outcomes.push({
            selectionId: `${matchId}:corners:${side}:${point}`,
            matchId,
            marketType: "corners",
            category: "specials",
            label: `${side === "over" ? "Más" : "Menos"} de ${point} córners`,
            shortLabel: `Córners ${side === "over" ? "+" : "-"}${point}`,
            side,
            point,
            odds: Number(odd.toFixed(2)),
            bookmaker: selectedBook.name.toLowerCase(),
            oddsSource,
            bookmakerLabel,
          });
        }
      }

      // 5. Cards Over/Under (+3.5, +4.5)
      if (bet.id === 80 || lowerName.includes("cards over")) {
        for (const v of bet.values) {
          const odd = Number(v.odd);
          if (!Number.isFinite(odd) || odd <= 1.05) continue;
          const m = v.value.match(/^(Over|Under)\s+([0-9.]+)$/i);
          if (!m) continue;
          const side = m[1].toLowerCase() === "over" ? "over" : "under";
          const point = Number(m[2]);
          if (point !== 3.5 && point !== 4.5 && point !== 5.5) continue;

          outcomes.push({
            selectionId: `${matchId}:cards:${side}:${point}`,
            matchId,
            marketType: "cards",
            category: "specials",
            label: `${side === "over" ? "Más" : "Menos"} de ${point} tarjetas`,
            shortLabel: `Tarjetas ${side === "over" ? "+" : "-"}${point}`,
            side,
            point,
            odds: Number(odd.toFixed(2)),
            bookmaker: selectedBook.name.toLowerCase(),
            oddsSource,
            bookmakerLabel,
          });
        }
      }
    }

    return outcomes;
  } catch {
    return [];
  }
}

export async function GET(request: NextRequest) {
  const now = new Date();
  const nowMs = now.getTime();
  const tzParam = request.nextUrl.searchParams.get("tz") || DEFAULT_TIMEZONE;
  const dateParam = request.nextUrl.searchParams.get("date");
  const forceRefresh = request.nextUrl.searchParams.get("force") === "1";
  const todayLima = dateParam || getDateKeyInTimezone(now, tzParam);
  const tomorrowLima = getTomorrowDateKeyInTimezone(now, tzParam);
  const updatedAt = now.toISOString();
  const cacheHeader = forceRefresh
    ? "no-store, max-age=0"
    : "public, s-maxage=900, stale-while-revalidate=300";

  const apiFootballKey = process.env.API_FOOTBALL_KEY?.trim();
  const hasOddsKey = Boolean(process.env.THE_ODDS_API_KEY?.trim());

  if (!apiFootballKey && !hasOddsKey) {
    const mockMatches = getMockMatchesForDate(todayLima, tzParam);
    const todayCount = mockMatches.filter((m) => m.dayLabel === "Hoy").length;
    const tomorrowCount = mockMatches.length - todayCount;

    const payload: MatchesApiResponse = {
      source: "mock",
      date: todayLima,
      tomorrowDate: tomorrowLima,
      timezone: tzParam,
      updatedAt,
      matches: mockMatches,
      notice:
        "Modo Datos de Prueba activo: configura API_FOOTBALL_KEY y THE_ODDS_API_KEY en Vercel para datos reales.",
      diagnostics: {
        provider: "mock",
        status: "mock",
        todayCount,
        tomorrowCount,
      },
    };
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": cacheHeader,
      },
    });
  }

  if (!apiFootballKey && hasOddsKey) {
    const payload: MatchesApiResponse = {
      source: "live",
      date: todayLima,
      tomorrowDate: tomorrowLima,
      timezone: tzParam,
      updatedAt,
      matches: [],
      diagnostics: {
        provider: "api-football",
        status: "partial",
        errorDetail: "API_FOOTBALL_KEY no configurada; usando cartelera de The Odds API",
        todayCount: 0,
        tomorrowCount: 0,
      },
    };
    return NextResponse.json(payload, {
      headers: { "Cache-Control": cacheHeader },
    });
  }

  try {
    const todayResult = await fetchApiFootballDate(
      todayLima,
      tzParam,
      apiFootballKey!,
      forceRefresh
    );

    if (todayResult.errorDetail && todayResult.fixtures.length === 0) {
      const payload: MatchesApiResponse = {
        source: hasOddsKey ? "live" : "mock",
        date: todayLima,
        tomorrowDate: tomorrowLima,
        timezone: tzParam,
        updatedAt,
        matches: hasOddsKey ? [] : getMockMatchesForDate(todayLima, tzParam),
        notice: `API-Football: ${todayResult.errorDetail}`,
        diagnostics: {
          provider: "api-football",
          status: "error",
          httpStatus: todayResult.httpStatus,
          errorDetail: todayResult.errorDetail,
          todayCount: 0,
          tomorrowCount: 0,
        },
      };
      return NextResponse.json(payload, {
        headers: { "Cache-Control": "no-store, max-age=0" },
      });
    }

    const isFixturePreMatch = (f: ApiFootballFixture) =>
      isMatchUpcomingPreMatch(
        {
          commenceTime: f.fixture.date,
          status: mapFixtureStatus(f.fixture.status.short),
          rawStatusCode: f.fixture.status.short,
        },
        nowMs
      );

    const upcomingToday = todayResult.fixtures.filter(isFixturePreMatch);
    const startedOrFinishedToday = todayResult.fixtures.filter(
      (f) => !isFixturePreMatch(f)
    );

    let upcomingFixtures = [...upcomingToday];
    let windowExtended24h = false;

    // Automatically extend to the next 24 hours (tomorrow in Peru) if fewer than 4 upcoming pre-match fixtures remain today
    if (upcomingToday.length < 4) {
      const tomorrowResult = await fetchApiFootballDate(
        tomorrowLima,
        tzParam,
        apiFootballKey!,
        forceRefresh
      );
      const next24hTomorrow = tomorrowResult.fixtures.filter(
        (f) =>
          isFixturePreMatch(f) && isUpcomingWithinHours(f.fixture.date, nowMs, 24)
      );
      if (next24hTomorrow.length > 0) {
        windowExtended24h = true;
        upcomingFixtures = [...upcomingFixtures, ...next24hTomorrow];
      }
    }

    // Sort upcoming fixtures by league priority then kickoff, and keep up to 48 upcoming + 12 live/finished for secondary tab
    const sortedUpcoming = upcomingFixtures
      .sort((a, b) => {
        const prioDiff = getLeaguePriority(a.league.id) - getLeaguePriority(b.league.id);
        if (prioDiff !== 0) return prioDiff;
        return new Date(a.fixture.date).getTime() - new Date(b.fixture.date).getTime();
      })
      .slice(0, 48);

    const sortedNonPreMatch = startedOrFinishedToday
      .sort((a, b) => {
        const prioDiff = getLeaguePriority(a.league.id) - getLeaguePriority(b.league.id);
        if (prioDiff !== 0) return prioDiff;
        return new Date(b.fixture.date).getTime() - new Date(a.fixture.date).getTime();
      })
      .slice(0, 12);

    const selectedFixtures = [...sortedUpcoming, ...sortedNonPreMatch];

    // Enrich top 4 highest-priority UPCOMING pre-match football fixtures with API-Football extra odds
    const topForSpecialOdds = sortedUpcoming.slice(0, 4);

    const extraOddsMap = new Map<number, BetanoOutcome[]>();
    if (topForSpecialOdds.length > 0) {
      const extraResults = await Promise.all(
        topForSpecialOdds.map(async (f) => ({
          id: f.fixture.id,
          outcomes: await fetchFixtureExtraOdds(f, apiFootballKey!, forceRefresh),
        }))
      );
      for (const item of extraResults) {
        if (item.outcomes.length > 0) {
          extraOddsMap.set(item.id, item.outcomes);
        }
      }
    }

    const liveFootballMatches: MatchItem[] = selectedFixtures.map((f) => ({
      id: `fb-${f.fixture.id}`,
      externalId: String(f.fixture.id),
      sport: "football",
      league: f.league.name,
      leagueCountry: f.league.country,
      leaguePriority: getLeaguePriority(f.league.id),
      homeTeam: f.teams.home.name,
      awayTeam: f.teams.away.name,
      commenceTime: f.fixture.date,
      status: mapFixtureStatus(f.fixture.status.short),
      rawStatusCode: f.fixture.status.short,
      stats: buildBaselineFootballStats(f.fixture.id),
      statsSource: "api_football",
      dayLabel: getPeruDayLabel(f.fixture.date, todayLima, tzParam),
      extraOdds: extraOddsMap.get(f.fixture.id),
    }));

    const todayCount = liveFootballMatches.filter((m) => m.dayLabel === "Hoy").length;
    const tomorrowCount = liveFootballMatches.length - todayCount;

    const payload: MatchesApiResponse = {
      source: "live",
      date: todayLima,
      tomorrowDate: tomorrowLima,
      timezone: tzParam,
      updatedAt,
      matches: liveFootballMatches,
      diagnostics: {
        provider: "api-football",
        status: liveFootballMatches.length > 0 ? "ok" : "partial",
        httpStatus: todayResult.httpStatus,
        windowExtended24h,
        todayCount,
        tomorrowCount,
        specialOddsEnriched: extraOddsMap.size,
      },
    };

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": cacheHeader,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error de conexión";
    const payload: MatchesApiResponse = {
      source: hasOddsKey ? "live" : "mock",
      date: todayLima,
      tomorrowDate: tomorrowLima,
      timezone: tzParam,
      updatedAt,
      matches: hasOddsKey ? [] : getMockMatchesForDate(todayLima, tzParam),
      notice: `API-Football error: ${message}`,
      diagnostics: {
        provider: "api-football",
        status: "error",
        errorDetail: message,
        todayCount: 0,
        tomorrowCount: 0,
      },
    };
    return NextResponse.json(payload);
  }
}
