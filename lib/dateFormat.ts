/**
 * Shared human-facing date formatting utilities.
 *
 * Keeps database values, Supabase queries, sorting keys, and URL params
 * strictly in ISO `YYYY-MM-DD`, while formatting every visible UI & Excel
 * date string consistently as `dd/mm/yyyy`.
 */

export function extractIsoDatePart(raw: string | null | undefined): string {
  const s = (raw || "").trim();
  if (!s) return "";
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }
  return "";
}

export function formatDisplayDate(raw: string | null | undefined): string {
  const s = (raw || "").trim();
  if (!s) return "—";

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }

  const dmyMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (dmyMatch) {
    return s;
  }

  return s;
}

export function formatDisplayDateRange(
  fromRaw: string | null | undefined,
  toRaw: string | null | undefined
): string {
  const fromStr = formatDisplayDate(fromRaw);
  const toStr = formatDisplayDate(toRaw);
  if (fromStr === "—" && toStr === "—") return "—";
  if (fromStr === toStr) return fromStr;
  if (fromStr === "—") return toStr;
  if (toStr === "—") return fromStr;
  return `${fromStr} – ${toStr}`;
}

export function formatDisplayDateWithWeekday(
  raw: string | null | undefined
): string {
  const iso = extractIsoDatePart(raw);
  if (!iso) return formatDisplayDate(raw);
  const formatted = formatDisplayDate(iso);
  try {
    const d = new Date(`${iso}T00:00:00Z`);
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const wd = days[d.getUTCDay()];
    return wd ? `${formatted} (${wd})` : formatted;
  } catch {
    return formatted;
  }
}

export function replaceIsoDatesInText(text: string | null | undefined): string {
  const s = text || "";
  return s.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, "$3/$2/$1");
}
