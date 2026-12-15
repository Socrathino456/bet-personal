import type { Currency, MarketType, MatchDayLabel } from "@/types/betting";

export const DEFAULT_TIMEZONE = "America/Lima";

export function formatMoney(amount: number, currency: Currency, showSign = false): string {
  const symbol = currency === "PEN" ? "S/" : "$";
  const absFormatted = new Intl.NumberFormat("es-PE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(amount));

  if (amount < 0) return `-${symbol} ${absFormatted}`;
  if (showSign && amount > 0) return `+${symbol} ${absFormatted}`;
  return `${symbol} ${absFormatted}`;
}

export function formatPercent(ratioOrPct: number, isRatio = true, showSign = false): string {
  const pct = isRatio ? ratioOrPct * 100 : ratioOrPct;
  const sign = showSign && pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

export function formatOdds(odds: number): string {
  return odds.toFixed(2);
}

/**
 * Returns exact YYYY-MM-DD in America/Lima (or requested IANA timezone).
 * Never falls back to UTC toISOString() so Vercel UTC servers always resolve Peru's date.
 */
export function getDateKeyInTimezone(
  date: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE
): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: DEFAULT_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  }
}

/**
 * Returns tomorrow's YYYY-MM-DD date key in America/Lima (UTC-5).
 */
export function getTomorrowDateKeyInTimezone(
  date: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE
): string {
  const plus24h = new Date(date.getTime() + 24 * 60 * 60 * 1000);
  return getDateKeyInTimezone(plus24h, timeZone);
}

/**
 * Determines whether an ISO kickoff timestamp falls on "Hoy" or "Mañana" in America/Lima.
 */
export function getPeruDayLabel(
  isoDate: string,
  todayKey: string,
  timeZone: string = DEFAULT_TIMEZONE
): MatchDayLabel {
  const matchDateKey = getDateKeyInTimezone(new Date(isoDate), timeZone);
  return matchDateKey === todayKey ? "Hoy" : "Mañana";
}

/**
 * Checks if a match kickoff is within the active Peru window:
 * from 2 hours ago (in-progress) through the next `hoursAhead` hours (default 24h)
 * or until the end of today in America/Lima.
 */
export function isWithinPeruWindow(
  isoDate: string,
  now: Date = new Date(),
  hoursAhead = 24,
  todayKeyLima?: string,
  timeZone: string = DEFAULT_TIMEZONE
): boolean {
  const ts = new Date(isoDate).getTime();
  if (!Number.isFinite(ts)) return false;

  const nowMs = now.getTime();
  const minMs = nowMs - 2 * 60 * 60 * 1000;
  const maxMs = nowMs + hoursAhead * 60 * 60 * 1000;

  if (ts >= minMs && ts <= maxMs) return true;

  // Also include any remaining match strictly on today's Peru date
  if (todayKeyLima) {
    const matchKey = getDateKeyInTimezone(new Date(ts), timeZone);
    if (matchKey === todayKeyLima && ts >= minMs) return true;
  }

  return false;
}

/**
 * Formats an ISO timestamp into explicit America/Lima HH:mm PET.
 */
export function formatLocalTime(
  isoDate: string,
  timeZone: string = DEFAULT_TIMEZONE,
  includePetSuffix = true
): string {
  try {
    const hhmm = new Intl.DateTimeFormat("es-PE", {
      timeZone: timeZone || DEFAULT_TIMEZONE,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(isoDate));
    return includePetSuffix ? `${hhmm} PET` : hhmm;
  } catch {
    return "--:-- PET";
  }
}

export function formatLocalDateHeader(dateKey: string): string {
  if (!dateKey) return "Hoy";
  try {
    const [year, month, day] = dateKey.split("-").map(Number);
    const utcDate = new Date(Date.UTC(year, (month ?? 1) - 1, day ?? 1, 12, 0, 0));
    const formatted = new Intl.DateTimeFormat("es-PE", {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(utcDate);
    return formatted.charAt(0).toUpperCase() + formatted.slice(1);
  } catch {
    return dateKey;
  }
}

export function getMarketTypeLabel(marketType: MarketType): string {
  switch (marketType) {
    case "h2h":
      return "Ganador (1X2 / ML)";
    case "double_chance":
      return "Doble Oportunidad";
    case "totals":
      return "Totales (Más/Menos)";
    case "btts":
      return "Ambos Anotan (BTTS)";
    case "spreads":
      return "Hándicap / Spread";
    case "corners":
      return "Córners Totales";
    case "cards":
      return "Tarjetas Totales";
    case "shots_on_target":
      return "Remates al Arco";
  }
}

export function getMarketShortBadge(marketType: MarketType): string {
  switch (marketType) {
    case "h2h":
      return "1X2 / ML";
    case "double_chance":
      return "Doble Op.";
    case "totals":
      return "Totales";
    case "btts":
      return "BTTS";
    case "spreads":
      return "Spread";
    case "corners":
      return "Córners";
    case "cards":
      return "Tarjetas";
    case "shots_on_target":
      return "Remates";
  }
}

export function getMarketCategory(marketType: MarketType): "principal" | "goals_btts" | "specials" {
  if (marketType === "h2h" || marketType === "double_chance" || marketType === "spreads") {
    return "principal";
  }
  if (marketType === "totals" || marketType === "btts") {
    return "goals_btts";
  }
  return "specials";
}

export function getSportPriorityRank(sport: "football" | "basketball" | "other"): number {
  if (sport === "football") return 0;
  if (sport === "basketball") return 1;
  return 2;
}

const TEAM_STOP_WORDS = new Set([
  "fc",
  "cf",
  "sc",
  "ac",
  "cd",
  "ca",
  "ud",
  "rcd",
  "sd",
  "afc",
  "as",
  "ss",
  "ssc",
  "fk",
  "sk",
  "bk",
  "club",
  "deportivo",
  "sporting",
  "atletico",
  "athletic",
  "real",
  "de",
  "del",
  "la",
  "el",
  "los",
  "las",
  "the",
  "united",
  "utd",
  "city",
  "sv",
  "tsv",
  "vfb",
  "vfl",
  "rb",
  "ogc",
  "osc",
  "rc",
  "us",
  "ec",
  "ad",
  "cp",
  "sd",
  "fbc",
]);

const TEAM_ALIAS_MAP: Record<string, string> = {
  psg: "parissaintgermain",
  parissg: "parissaintgermain",
  mancity: "manchestercity",
  manutd: "manchesterunited",
  manunited: "manchesterunited",
  inter: "intermilan",
  interdemilan: "intermilan",
  internazionale: "intermilan",
  atleticomadrid: "atleticomadrid",
  atleticodemadrid: "atleticomadrid",
  bayern: "bayernmunich",
  bayernmunchen: "bayernmunich",
  spurs: "tottenham",
  tottenhamhotspur: "tottenham",
  wolves: "wolverhampton",
  wolverhamptonwanderers: "wolverhampton",
  lalakers: "losangeleslakers",
  laclippers: "losangelesclippers",
  okcthunder: "oklahomacitythunder",
  okc: "oklahomacitythunder",
  gsw: "goldenstatewarriors",
  warriors: "goldenstatewarriors",
  celtics: "bostonceltics",
  nuggets: "denvernuggets",
  mavericks: "dallasmavericks",
  mavs: "dallasmavericks",
  sixers: "philadelphia76ers",
  "76ers": "philadelphia76ers",
};

/**
 * Extracts normalized tokens from a team name (lowercase, no accents, no club affixes).
 */
export function getNormalizedTeamTokens(name: string): string[] {
  const cleaned = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .trim();

  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const filtered = rawTokens.filter((t) => !TEAM_STOP_WORDS.has(t) && t.length > 1);
  return filtered.length > 0 ? filtered : rawTokens;
}

export function normalizeTeamName(name: string): string {
  const compact = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");

  if (TEAM_ALIAS_MAP[compact]) return TEAM_ALIAS_MAP[compact];

  const tokens = getNormalizedTeamTokens(name);
  const joined = tokens.join("");
  return TEAM_ALIAS_MAP[joined] ?? joined;
}

/**
 * Flexible team matching between API-Football and The Odds API:
 * handles accents, club prefixes/suffixes (FC/CF/SC/Club), aliases, and partial token overlap.
 */
export function teamsMatchFlexibly(nameA: string, nameB: string): boolean {
  const normA = normalizeTeamName(nameA);
  const normB = normalizeTeamName(nameB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  // Substring containment for names like "intermilan" vs "inter" or "arsenal" vs "arsenalfc"
  const shorter = normA.length <= normB.length ? normA : normB;
  const longer = normA.length > normB.length ? normA : normB;
  if (shorter.length >= 4 && longer.includes(shorter)) {
    return true;
  }

  // Token overlap (e.g., "Brighton Hove Albion" vs "Brighton")
  const tokensA = getNormalizedTeamTokens(nameA);
  const tokensB = getNormalizedTeamTokens(nameB);
  if (tokensA.length === 0 || tokensB.length === 0) return false;

  const setB = new Set(tokensB);
  let sharedStrongTokens = 0;
  for (const tok of tokensA) {
    if (setB.has(tok) && tok.length >= 4) {
      sharedStrongTokens += 1;
    } else if (
      tok.length >= 5 &&
      tokensB.some((tb) => tb.length >= 5 && (tb.includes(tok) || tok.includes(tb)))
    ) {
      sharedStrongTokens += 1;
    }
  }

  const minTokens = Math.min(tokensA.length, tokensB.length);
  return sharedStrongTokens >= 1 && sharedStrongTokens / minTokens >= 0.5;
}
