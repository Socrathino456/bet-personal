import type { AutoRefreshIntervalMinutes, OddsMovement } from "@/types/betting";

const SNAPSHOT_KEY_PREFIX = "bet-personal:odds-snapshot:";
const REFRESH_PREF_KEY = "bet-personal:refresh-pref:v1";

export const STRONG_DROP_THRESHOLD_PCT = -5;
export const LOW_QUOTA_THRESHOLD = 50;
export const MANUAL_REFRESH_COOLDOWN_MS = 3 * 60 * 1000; // 3 minutes

export interface SelectionOddsSnapshot {
  initialOdds: number;
  previousOdds: number;
  latestOdds: number;
  updatedAt: string;
}

export interface DailyOddsSnapshot {
  dateKey: string;
  entries: Record<string, SelectionOddsSnapshot>;
}

export interface RefreshPreference {
  intervalMinutes: AutoRefreshIntervalMinutes;
}

export function loadRefreshPreference(): AutoRefreshIntervalMinutes {
  if (typeof window === "undefined") return 30;
  try {
    const raw = window.localStorage.getItem(REFRESH_PREF_KEY);
    if (!raw) return 30;
    const parsed = JSON.parse(raw) as Partial<RefreshPreference>;
    const v = parsed.intervalMinutes;
    if (v === 15 || v === 30 || v === 60 || v === 0) return v;
    return 30;
  } catch {
    return 30;
  }
}

export function saveRefreshPreference(intervalMinutes: AutoRefreshIntervalMinutes): void {
  if (typeof window === "undefined") return;
  try {
    const payload: RefreshPreference = { intervalMinutes };
    window.localStorage.setItem(REFRESH_PREF_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Removes previous days' odds snapshots while leaving user balance, history, and settings untouched.
 */
export function cleanupOldOddsSnapshots(todayKeyLima: string): void {
  if (typeof window === "undefined" || !todayKeyLima) return;
  const activeKey = `${SNAPSHOT_KEY_PREFIX}${todayKeyLima}`;
  try {
    const keysToDelete: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(SNAPSHOT_KEY_PREFIX) && key !== activeKey) {
        keysToDelete.push(key);
      }
    }
    keysToDelete.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // Ignore storage access errors
  }
}

export function loadDailyOddsSnapshot(todayKeyLima: string): DailyOddsSnapshot {
  if (typeof window === "undefined" || !todayKeyLima) {
    return { dateKey: todayKeyLima, entries: {} };
  }
  cleanupOldOddsSnapshots(todayKeyLima);
  try {
    const raw = window.localStorage.getItem(`${SNAPSHOT_KEY_PREFIX}${todayKeyLima}`);
    if (!raw) return { dateKey: todayKeyLima, entries: {} };
    const parsed = JSON.parse(raw) as Partial<DailyOddsSnapshot>;
    if (parsed.dateKey !== todayKeyLima || !parsed.entries) {
      return { dateKey: todayKeyLima, entries: {} };
    }
    return {
      dateKey: todayKeyLima,
      entries: parsed.entries,
    };
  } catch {
    return { dateKey: todayKeyLima, entries: {} };
  }
}

function saveDailyOddsSnapshot(snapshot: DailyOddsSnapshot): void {
  if (typeof window === "undefined" || !snapshot.dateKey) return;
  try {
    window.localStorage.setItem(
      `${SNAPSHOT_KEY_PREFIX}${snapshot.dateKey}`,
      JSON.stringify(snapshot)
    );
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Computes percentage change ((current - previous) / previous) * 100 and flags Dropping Odds (<= -5%).
 */
export function buildOddsMovement(
  previousOdds: number,
  currentOdds: number,
  detectedAt: string
): OddsMovement | null {
  if (!Number.isFinite(previousOdds) || !Number.isFinite(currentOdds) || previousOdds <= 1.01) {
    return null;
  }
  const rawPct = ((currentOdds - previousOdds) / previousOdds) * 100;
  const deltaPct = Number(rawPct.toFixed(1));
  if (Math.abs(deltaPct) < 0.1) return null;

  return {
    previousOdds: Number(previousOdds.toFixed(2)),
    currentOdds: Number(currentOdds.toFixed(2)),
    deltaPct,
    direction: deltaPct < 0 ? "down" : "up",
    isStrongDrop: deltaPct <= STRONG_DROP_THRESHOLD_PCT,
    detectedAt,
  };
}

/**
 * Reconciles fresh API odds against today's persisted Peru-date snapshot.
 * - Never includes or overwrites user-edited manual Betano odds.
 * - Preserves detected movements across page reloads and identical 15-min cached fetches.
 */
export function reconcileDailyOddsSnapshot(
  todayKeyLima: string,
  freshApiOddsBySelectionId: Record<string, number>,
  nowIso: string = new Date().toISOString()
): Record<string, OddsMovement> {
  if (!todayKeyLima) return {};

  const snapshot = loadDailyOddsSnapshot(todayKeyLima);
  const nextEntries: Record<string, SelectionOddsSnapshot> = { ...snapshot.entries };
  const movements: Record<string, OddsMovement> = {};

  for (const [selectionId, rawFresh] of Object.entries(freshApiOddsBySelectionId)) {
    if (!Number.isFinite(rawFresh) || rawFresh <= 1.01) continue;
    const freshOdds = Number(rawFresh.toFixed(2));
    const existing = nextEntries[selectionId];

    if (!existing) {
      nextEntries[selectionId] = {
        initialOdds: freshOdds,
        previousOdds: freshOdds,
        latestOdds: freshOdds,
        updatedAt: nowIso,
      };
      continue;
    }

    let previousOdds = existing.previousOdds;
    let latestOdds = existing.latestOdds;
    let updatedAt = existing.updatedAt;

    if (Math.abs(freshOdds - existing.latestOdds) >= 0.01) {
      previousOdds = existing.latestOdds;
      latestOdds = freshOdds;
      updatedAt = nowIso;
      nextEntries[selectionId] = {
        initialOdds: existing.initialOdds,
        previousOdds,
        latestOdds,
        updatedAt,
      };
    }

    // Prefer immediate step change; if step change is minor but cumulative drop from opening is >= 5%, surface strongest drop
    const stepMove = buildOddsMovement(previousOdds, latestOdds, updatedAt);
    const openingMove = buildOddsMovement(existing.initialOdds, latestOdds, updatedAt);

    if (stepMove && stepMove.isStrongDrop) {
      movements[selectionId] = stepMove;
    } else if (openingMove && openingMove.isStrongDrop) {
      movements[selectionId] = openingMove;
    } else if (stepMove) {
      movements[selectionId] = stepMove;
    } else if (openingMove) {
      movements[selectionId] = openingMove;
    }
  }

  saveDailyOddsSnapshot({
    dateKey: todayKeyLima,
    entries: nextEntries,
  });

  return movements;
}
