import { ItemMaster, ShiftItemProductionRow } from "@/types";

export interface CanonicalItemInput {
  itemId?: string | null;
  itemKey?: string | null;
  itemCode?: string | null;
  itemName?: string | null;
}

export interface CanonicalItemResolved {
  canonicalKey: string;
  displayName: string;
  displayCode: string;
}

export interface CanonicalItemLookup {
  byId: Map<string, CanonicalItemResolved>;
  byName: Map<string, CanonicalItemResolved>;
  byCode: Map<string, CanonicalItemResolved>;
  byKey: Map<string, CanonicalItemResolved>;
}

/**
 * Normalizes human-facing item names / codes by collapsing whitespace and uppercasing.
 */
export function normalizeItemText(raw?: string | null): string {
  return String(raw || "")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();
}

/**
 * Detects synthetic internal master IDs such as `item_nef_4_1795933833706` or `item_5074_1796903563347`
 * so they are never rendered as human-facing item codes.
 */
export function looksLikeInternalItemId(raw?: string | null): boolean {
  const s = String(raw || "").trim();
  if (!s) return false;
  return /^item_.*_\d{8,}$/i.test(s) || /^item_[a-z0-9_]+_\d{6,}$/i.test(s);
}

export function sanitizeDisplayItemCode(
  rawCode?: string | null,
  rawId?: string | null
): string {
  const code = String(rawCode || "").trim();
  if (!code) return "";
  if (looksLikeInternalItemId(code)) return "";
  const id = String(rawId || "").trim();
  if (id && code.toLowerCase() === id.toLowerCase() && /^item_/i.test(code)) {
    return "";
  }
  return code;
}

/**
 * Builds a single-source-of-truth lookup table from Master Data items plus
 * optional Pre-QC production rows (used strictly to enrich missing codes or resolve
 * legacy/deleted items into a single canonical key).
 */
export function buildCanonicalItemLookup(
  masterItems?: ItemMaster[],
  prodRows?: ShiftItemProductionRow[]
): CanonicalItemLookup {
  const byId = new Map<string, CanonicalItemResolved>();
  const byName = new Map<string, CanonicalItemResolved>();
  const byCode = new Map<string, CanonicalItemResolved>();
  const byKey = new Map<string, CanonicalItemResolved>();
  const entriesByCanonical = new Map<string, CanonicalItemResolved>();

  const registerEntry = (
    entry: CanonicalItemResolved,
    ids: Array<string | null | undefined>,
    names: Array<string | null | undefined>,
    codes: Array<string | null | undefined>,
    keys: Array<string | null | undefined>
  ) => {
    for (const id of ids) {
      const nId = String(id || "").trim().toLowerCase();
      if (nId) byId.set(nId, entry);
    }
    for (const name of names) {
      const nName = normalizeItemText(name);
      if (nName) byName.set(nName, entry);
    }
    for (const code of codes) {
      const nCode = normalizeItemText(code);
      if (nCode && !looksLikeInternalItemId(code)) byCode.set(nCode, entry);
    }
    for (const key of keys) {
      const nKey = normalizeItemText(key);
      if (nKey) byKey.set(nKey, entry);
    }
  };

  // 1. Primary pass: Master Data items (deduplicated by normalized item name)
  for (const it of masterItems || []) {
    const cleanName = String(it.itemName || "").trim();
    const cleanCode = sanitizeDisplayItemCode(it.itemCode, it.id);
    const normName = normalizeItemText(cleanName);
    const normCode = normalizeItemText(cleanCode);
    const canonicalKey = normName || normCode || String(it.id || "").trim();
    if (!canonicalKey) continue;

    let entry = entriesByCanonical.get(canonicalKey);
    if (!entry) {
      entry = {
        canonicalKey,
        displayName: cleanName || cleanCode || canonicalKey,
        displayCode: cleanCode,
      };
      entriesByCanonical.set(canonicalKey, entry);
    } else {
      if (!entry.displayCode && cleanCode) {
        entry.displayCode = cleanCode;
      }
      if (!entry.displayName && cleanName) {
        entry.displayName = cleanName;
      }
    }

    registerEntry(entry, [it.id], [cleanName], [cleanCode], [cleanCode, cleanName]);
  }

  // 2. Secondary pass: Production rows enrich codes / keys and unify deleted items
  for (const p of prodRows || []) {
    const cleanName = String(p.itemName || "").trim();
    const cleanCode = sanitizeDisplayItemCode(p.itemCode, p.itemId);
    const rawKey = String(p.itemKey || "").trim();
    const normId = String(p.itemId || "").trim().toLowerCase();
    const normName = normalizeItemText(cleanName);
    const normCode = normalizeItemText(cleanCode);
    const normKey = normalizeItemText(rawKey);

    let existing =
      (normId && byId.get(normId)) ||
      (normName && byName.get(normName)) ||
      (normCode && byCode.get(normCode)) ||
      (normKey && (byKey.get(normKey) || byCode.get(normKey) || byName.get(normKey)));

    if (!existing) {
      const canonicalKey =
        normName || normCode || normKey || String(p.itemId || "").trim();
      if (!canonicalKey) continue;
      existing = entriesByCanonical.get(canonicalKey);
      if (!existing) {
        existing = {
          canonicalKey,
          displayName: cleanName || cleanCode || rawKey || canonicalKey,
          displayCode:
            cleanCode ||
            (!looksLikeInternalItemId(rawKey) &&
            normalizeItemText(rawKey) !== normalizeItemText(cleanName)
              ? rawKey
              : ""),
        };
        entriesByCanonical.set(canonicalKey, existing);
      }
    } else if (!existing.displayCode && cleanCode) {
      existing.displayCode = cleanCode;
    }

    registerEntry(
      existing,
      [p.itemId],
      [cleanName],
      [cleanCode],
      [rawKey, cleanCode, cleanName]
    );
  }

  return { byId, byName, byCode, byKey };
}

/**
 * Resolves any log, production, or QC row into its single canonical item identity.
 */
export function resolveCanonicalItem(
  input: CanonicalItemInput,
  lookup?: CanonicalItemLookup
): CanonicalItemResolved | null {
  const rawId = String(input.itemId || "").trim();
  const rawKey = String(input.itemKey || "").trim();
  const rawCode = String(input.itemCode || "").trim();
  const rawName = String(input.itemName || "").trim();

  const normId = rawId.toLowerCase();
  const normName = normalizeItemText(rawName);
  const normCode = normalizeItemText(rawCode);
  const normKey = normalizeItemText(rawKey);
  const normIdAsCode = normalizeItemText(rawId);

  if (lookup) {
    const matched =
      (normId && lookup.byId.get(normId)) ||
      (normName && lookup.byName.get(normName)) ||
      (normCode && lookup.byCode.get(normCode)) ||
      (normKey &&
        (lookup.byKey.get(normKey) ||
          lookup.byCode.get(normKey) ||
          lookup.byName.get(normKey))) ||
      (normIdAsCode &&
        !looksLikeInternalItemId(rawId) &&
        (lookup.byCode.get(normIdAsCode) || lookup.byKey.get(normIdAsCode)));

    if (matched) {
      const fallbackCode =
        sanitizeDisplayItemCode(rawCode, rawId) ||
        (!looksLikeInternalItemId(rawKey) &&
        normKey !== normalizeItemText(matched.displayName)
          ? rawKey
          : "");
      return {
        canonicalKey: matched.canonicalKey,
        displayName: matched.displayName || rawName || rawCode || rawId,
        displayCode: matched.displayCode || fallbackCode,
      };
    }
  }

  const canonicalKey = normName || normCode || normKey || rawId;
  if (!canonicalKey) return null;

  const displayName = rawName || sanitizeDisplayItemCode(rawCode, rawId) || rawKey || rawId;
  const cleanCode = sanitizeDisplayItemCode(rawCode, rawId);
  const cleanKeyAsCode =
    !looksLikeInternalItemId(rawKey) &&
    normKey &&
    normKey !== normalizeItemText(displayName)
      ? rawKey
      : "";

  return {
    canonicalKey,
    displayName,
    displayCode: cleanCode || cleanKeyAsCode,
  };
}
