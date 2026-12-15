export type Currency = "PEN" | "USD";

export type RiskProfile = "conservador" | "moderado" | "agresivo";

export type SportType = "football" | "basketball";

export type MarketType = "h2h" | "totals" | "spreads";

export type MatchStatus = "scheduled" | "live" | "finished";

export type FormResult = "W" | "D" | "L";

export type BetStatus = "pending" | "won" | "lost" | "void";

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

export interface MatchItem {
  id: string;
  externalId: string;
  sport: SportType;
  league: string;
  leagueCountry: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  status: MatchStatus;
  stats: MatchStats;
}

export interface BetanoOutcome {
  selectionId: string;
  matchId: string;
  marketType: MarketType;
  label: string;
  shortLabel: string;
  side: "home" | "away" | "draw" | "over" | "under";
  point?: number;
  odds: number;
  bookmaker: "betano";
}

export interface BetanoOddsEntry {
  matchId: string;
  homeTeam: string;
  awayTeam: string;
  availableOnBetano: boolean;
  lastUpdated: string;
  outcomes: BetanoOutcome[];
}

export interface EvaluatedSelection extends BetanoOutcome {
  matchLabel: string;
  homeTeam: string;
  awayTeam: string;
  sport: SportType;
  league: string;
  commenceTime: string;
  estimatedProb: number;
  impliedProb: number;
  edge: number;
  expectedValue: number;
  isValueBet: boolean;
  confidenceScore: number;
  reasoning: string;
}

export interface MatchWithAnalysis extends MatchItem {
  availableOnBetano: boolean;
  oddsLastUpdated: string | null;
  selections: EvaluatedSelection[];
  bestSelection: EvaluatedSelection | null;
  valueBetCount: number;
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
  stopLossPct: number;
  stopWinPct: number;
  timezone: string;
  hasOnboarded: boolean;
}

export interface MatchesApiResponse {
  source: "live" | "mock";
  date: string;
  timezone: string;
  updatedAt: string;
  matches: MatchItem[];
  notice?: string;
}

export interface OddsApiResponse {
  source: "live" | "mock";
  bookmaker: "betano";
  updatedAt: string;
  oddsByMatch: Record<string, BetanoOddsEntry>;
  notice?: string;
}
