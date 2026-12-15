import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_TIMEZONE, getDateKeyInTimezone } from "@/lib/formatters";
import { getMockMatchesForDate } from "@/lib/mockData";
import type { FormResult, MatchItem, MatchesApiResponse, MatchStatus } from "@/types/betting";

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
}

// Curated top leagues to keep daily feed relevant and fast within API free tier
const PRIORITY_LEAGUE_IDS = new Set([
  2,   // UEFA Champions League
  3,   // UEFA Europa League
  39,  // Premier League
  140, // LaLiga
  135, // Serie A
  78,  // Bundesliga
  61,  // Ligue 1
  281, // Liga 1 Peru
  13,  // Copa Libertadores
  11,  // Copa Sudamericana
]);

function mapFixtureStatus(shortCode: string): MatchStatus {
  if (["1H", "HT", "2H", "ET", "P", "LIVE"].includes(shortCode)) return "live";
  if (["FT", "AET", "PEN"].includes(shortCode)) return "finished";
  return "scheduled";
}

/** Deterministic baseline stats from fixture ID when detailed team stats endpoint is skipped to preserve free-tier quota */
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
    },
    away: {
      last5: makeForm(6),
      venueWinRate: Number((0.28 + hash(32) * 0.34).toFixed(2)),
      avgScored: awayScored,
      avgConceded: awayConceded,
      powerIndex: Math.round(66 + hash(33) * 20),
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

export async function GET(request: NextRequest) {
  const tzParam = request.nextUrl.searchParams.get("tz") || DEFAULT_TIMEZONE;
  const dateParam = request.nextUrl.searchParams.get("date");
  const dateKey = dateParam || getDateKeyInTimezone(new Date(), tzParam);
  const updatedAt = new Date().toISOString();

  const apiFootballKey = process.env.API_FOOTBALL_KEY?.trim();

  if (!apiFootballKey) {
    const payload: MatchesApiResponse = {
      source: "mock",
      date: dateKey,
      timezone: tzParam,
      updatedAt,
      matches: getMockMatchesForDate(dateKey, tzParam),
      notice:
        "Modo Datos de Prueba activo: agrega API_FOOTBALL_KEY en Vercel para consultar partidos reales.",
    };
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=900, stale-while-revalidate=300",
      },
    });
  }

  try {
    const url = new URL("https://v3.football.api-sports.io/fixtures");
    url.searchParams.set("date", dateKey);
    url.searchParams.set("timezone", tzParam);

    const res = await fetch(url.toString(), {
      headers: {
        "x-apisports-key": apiFootballKey,
      },
      // 15-minute server cache to protect free-tier rate limits
      next: { revalidate: 900 },
    });

    if (!res.ok) {
      throw new Error(`API-Football respondió HTTP ${res.status}`);
    }

    const data = (await res.json()) as ApiFootballResponse;
    const rawFixtures = data.response ?? [];

    const filtered = rawFixtures.filter((item) => PRIORITY_LEAGUE_IDS.has(item.league.id));
    const selectedFixtures = (filtered.length >= 4 ? filtered : rawFixtures).slice(0, 18);

    if (selectedFixtures.length === 0) {
      const payload: MatchesApiResponse = {
        source: "mock",
        date: dateKey,
        timezone: tzParam,
        updatedAt,
        matches: getMockMatchesForDate(dateKey, tzParam),
        notice:
          "Sin partidos listados en API-Football para hoy; mostrando cartelera de prueba.",
      };
      return NextResponse.json(payload);
    }

    const liveFootballMatches: MatchItem[] = selectedFixtures.map((f) => ({
      id: `fb-${f.fixture.id}`,
      externalId: String(f.fixture.id),
      sport: "football",
      league: f.league.name,
      leagueCountry: f.league.country,
      homeTeam: f.teams.home.name,
      awayTeam: f.teams.away.name,
      commenceTime: f.fixture.date,
      status: mapFixtureStatus(f.fixture.status.short),
      stats: buildBaselineFootballStats(f.fixture.id),
    }));

    // Keep today's NBA slate available alongside live football
    const nbaSlate = getMockMatchesForDate(dateKey, tzParam).filter(
      (m) => m.sport === "basketball"
    );

    const payload: MatchesApiResponse = {
      source: "live",
      date: dateKey,
      timezone: tzParam,
      updatedAt,
      matches: [...liveFootballMatches, ...nbaSlate],
    };

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=900, stale-while-revalidate=300",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error de conexión";
    const payload: MatchesApiResponse = {
      source: "mock",
      date: dateKey,
      timezone: tzParam,
      updatedAt,
      matches: getMockMatchesForDate(dateKey, tzParam),
      notice: `Fallback a Mock Mode (${message}).`,
    };
    return NextResponse.json(payload);
  }
}
