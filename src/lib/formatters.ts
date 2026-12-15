import type { Currency, MarketType } from "@/types/betting";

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
 * Returns YYYY-MM-DD for the current date in the given IANA timezone (default America/Lima).
 */
export function getDateKeyInTimezone(date: Date = new Date(), timeZone: string = DEFAULT_TIMEZONE): string {
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    return formatter.format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * Formats an ISO timestamp into local HH:mm in the user's timezone (default America/Lima).
 */
export function formatLocalTime(isoDate: string, timeZone: string = DEFAULT_TIMEZONE): string {
  try {
    return new Intl.DateTimeFormat("es-PE", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(isoDate));
  } catch {
    return "--:--";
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
    case "totals":
      return "Totales (Más/Menos)";
    case "spreads":
      return "Hándicap / Spread";
  }
}

export function normalizeTeamName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(fc|cf|sc|ac|cd|club|deportivo|sporting|atletico|the)\b/g, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}
