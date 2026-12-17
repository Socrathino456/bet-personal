export type Currency = "PEN" | "USD";

export type RiskProfile = "conservador" | "moderado" | "agresivo";

/** Strict priority order: 1. football, 2. basketball (NBA), 3. other */
export type SportType = "football" | "basketball" | "other";

export type MarketType =
  | "h2h"
  | "double_chance"
  | "totals"
  | "btts"
  | "spreads"
  | "corners"
  | "cards"
  | "shots_on_target";

export type MarketCategory = "principal" | "goals_btts" | "specials";

export type MatchStatus = "scheduled" | "live" | "finished";

export type FormResult = "W" | "D" | "L";

export type BetStatus = "pending" | "won" | "lost" | "void";

export type OddsSourceType = "betano" | "reference" | "none";

export type MatchDayLabel = "Hoy" | "Mañana";

export type StatsSourceType = "api_football" | "no_vig_market" | "mock";

export type ValueVerdict = "value_bet" | "fair" | "no_value";

export type AutoRefreshIntervalMinutes = 15 | 30 | 60 | 0;

export interface OddsMovement {
  previousOdds: number;
  currentOdds: number;
  /** Percentage change: ((current - previous) / previous) * 100 */
  deltaPct: number;
  direction: "down" | "up" | "flat";
  /** True when odds dropped by 5% or more (deltaPct <= -5) */
  isStrongDrop: boolean;
  detectedAt: string;
}

export interface TeamRecentStats {
  last5: FormResult[];
  /** Win rate in current venue context (home win rate for home team, away win rate for away team) */
  venueWinRate: number;
  /** Average goals (football) or points (NBA) scored per match */
  avgScored: number;
  /** Average goals (football) or points (NBA) conceded per match */
  avgConceded: number;
  /** Recent goal/point differential trend */
  powerIndex: number;
  /** Optional football special averages (corners, cards, shots on target) */
  avgCornersFor?: number;
  avgCornersAgainst?: number;
  avgCards?: number;
  avgShotsOnTargetFor?: number;
  avgShotsOnTargetAgainst?: number;
}

export interface HeadToHeadSummary {
  homeWins: number;
  draws: number;
  awayWins: number;
  avgTotal: number;
  sampleSize: number;
}

export interface MatchStats {
  home: TeamRecentStats;
  away: TeamRecentStats;
  h2h: HeadToHeadSummary;
}

export interface OnDemandPrediction {
  percentHome: number;
  percentDraw: number;
  percentAway: number;
  advice?: string;
  underOver?: string;
  goalsHome?: number;
  goalsAway?: number;
  homeAvgScored?: number;
  homeAvgConceded?: number;
  awayAvgScored?: number;
  awayAvgConceded?: number;
}

export interface BetanoOutcome {
  selectionId: string;
  matchId: string;
  marketType: MarketType;
  category?: MarketCategory;
  label: string;
  shortLabel: string;
  side: "home" | "away" | "draw" | "over" | "under" | "yes" | "no" | "1x" | "x2" | "12";
  point?: number;
  odds: number;
  bookmaker: string;
  oddsSource?: "betano" | "reference";
  bookmakerLabel?: string;
  /** True when projected statistically without live bookmaker odd (user verifies/edits in Betano app) */
  isSpecialEstimate?: boolean;
  /** Minimum decimal odd required for positive expected value */
  minProfitableOdds?: number;
  /** Concise statistical projection label (e.g. "Proy. 10.2 córners") */
  statProjection?: string;
}

export interface MatchItem {
  id: string;
  externalId: string;
  sport: SportType;
  league: string;
  leagueCountry: string;
  leaguePriority?: number;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  status: MatchStatus;
  /** Original provider status code (e.g. NS, 1H, HT, FT, PST, CANC) */
  rawStatusCode?: string;
  stats: MatchStats;
  statsSource?: StatsSourceType;
  dayLabel?: MatchDayLabel;
  /** Extra real odds (BTTS, Double Chance, Corners, Cards) fetched from API-Football when available */
  extraOdds?: BetanoOutcome[];
}

export interface BetanoOddsEntry {
  matchId: string;
  homeTeam: string;
  awayTeam: string;
  availableOnBetano: boolean;
  oddsSource: OddsSourceType;
  bookmakerLabel: string;
  lastUpdated: string;
  outcomes: BetanoOutcome[];
  sport?: SportType;
  league?: string;
  leagueCountry?: string;
  leaguePriority?: number;
  commenceTime?: string;
}

export interface EvaluatedSelection extends BetanoOutcome {
  category: MarketCategory;
  matchLabel: string;
  homeTeam: string;
  awayTeam: string;
  sport: SportType;
  league: string;
  commenceTime: string;
  dayLabel: MatchDayLabel;
  oddsSource: "betano" | "reference";
  bookmakerLabel: string;
  estimatedProb: number;
  impliedProb: number;
  edge: number;
  expectedValue: number;
  isValueBet: boolean;
  valueVerdict: ValueVerdict;
  selectionTag: "value_ev" | "high_prob" | "special_verify" | "standard";
  confidenceScore: number;
  reasoning: string;
  isSpecialEstimate: boolean;
  minProfitableOdds: number;
  hasCustomOddsOverride?: boolean;
  oddsMovement?: OddsMovement;
  /** True when this >=80% low-variance Banker selection is intentionally shared across 2 tickets */
  isRepeatedBanker?: boolean;
}

export interface MatchWithAnalysis extends MatchItem {
  availableOnBetano: boolean;
  oddsSource: OddsSourceType;
  bookmakerLabel: string;
  hasOdds: boolean;
  /** True only if status is scheduled and kickoff is > 5 minutes in the future */
  isPreMatch: boolean;
  /** True when user ran on-demand analysis or entered custom Betano odds on this match */
  onDemandAnalyzed?: boolean;
  predictionAdvice?: string;
  dayLabel: MatchDayLabel;
  oddsLastUpdated: string | null;
  selections: EvaluatedSelection[];
  bestSelection: EvaluatedSelection | null;
  valueBetCount: number;
  droppingOddsCount: number;
  topDroppingSelection: EvaluatedSelection | null;
}

export interface MatchAnalyzeApiResponse {
  fixtureId: string;
  source: "live" | "mock";
  updatedAt: string;
  oddsEntry: BetanoOddsEntry | null;
  prediction: OnDemandPrediction | null;
  notice?: string;
}

export type TicketCode = "A" | "B" | "C";

export interface TicketSingleAllocation {
  selection: EvaluatedSelection;
  stake: number;
  potentialReturn: number;
  netProfit: number;
  kellyFraction: number;
}

export interface GeneratedTicket {
  id: string;
  code: TicketCode;
  type: "safe_singles" | "balanced_parlay" | "value_high_return";
  title: string;
  subtitle: string;
  selections: EvaluatedSelection[];
  singleAllocations?: TicketSingleAllocation[];
  combinedOdds: number;
  stake: number;
  potentialReturn: number;
  netProfit: number;
  confidencePct: number;
  expectedValuePct: number;
  kellyFractionUsed: number;
  rationale: string;
  fallbackMode?: boolean;
  tagLabel?: string;
}

export interface RiskConfig {
  id: RiskProfile;
  label: string;
  description: string;
  baseUnitPct: number;
  dailyCapPct: number;
  kellyMultiplier: number;
  maxSingleStakePct: number;
  defaultStopLossPct: number;
  defaultStopWinPct: number;
}

export interface RecordedSelectionSummary {
  selectionId: string;
  matchId: string;
  matchLabel: string;
  sport: SportType;
  league: string;
  marketType: MarketType;
  label: string;
  odds: number;
  estimatedProb: number;
  isValueBet: boolean;
  oddsSource?: "betano" | "reference";
}

export interface RecordedBet {
  id: string;
  createdAt: string;
  dateKey: string;
  isSimulation: boolean;
  ticketCode: TicketCode | "CUSTOM";
  title: string;
  selections: RecordedSelectionSummary[];
  combinedOdds: number;
  stake: number;
  potentialNetProfit: number;
  status: BetStatus;
  settledAt?: string;
  /** Net P&L once settled (+netProfit if won, -stake if lost, 0 if void/pending) */
  pnl: number;
}

export interface BankrollSettings {
  currency: Currency;
  realBalance: number;
  paperBalance: number;
  initialRealBalance: number;
  initialPaperBalance: number;
  riskProfile: RiskProfile;
  isSimulationMode: boolean;
  includeReferenceOdds: boolean;
  /** Default true: strictly prevents repeating any matchId across Ticket A, B, and C */
  noRepeatMatches: boolean;
  stopLossPct: number;
  stopWinPct: number;
  timezone: string;
  hasOnboarded: boolean;
}

export interface ApiDiagnostics {
  provider: "api-football" | "the-odds-api" | "mock";
  status: "ok" | "partial" | "error" | "mock";
  httpStatus?: number;
  errorDetail?: string;
  remainingQuota?: string;
  windowExtended24h?: boolean;
  todayCount?: number;
  tomorrowCount?: number;
  betanoCount?: number;
  referenceCount?: number;
  specialOddsEnriched?: number;
}

export interface MatchesApiResponse {
  source: "live" | "mock";
  date: string;
  tomorrowDate: string;
  timezone: string;
  updatedAt: string;
  matches: MatchItem[];
  notice?: string;
  diagnostics?: ApiDiagnostics;
}

export interface OddsApiResponse {
  source: "live" | "mock";
  bookmaker: "betano";
  date: string;
  tomorrowDate: string;
  timezone: string;
  updatedAt: string;
  oddsByMatch: Record<string, BetanoOddsEntry>;
  oddsEntries: BetanoOddsEntry[];
  notice?: string;
  diagnostics?: ApiDiagnostics;
}
