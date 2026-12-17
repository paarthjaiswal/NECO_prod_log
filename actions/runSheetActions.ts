"use server";

import { createAdminClient } from "@/utils/supabase/server";
import { buildCanonicalItemKey } from "@/services/storageService";
import { getMasterData } from "@/actions/shiftActions";
import { buildCanonicalItemLookup, resolveCanonicalItem } from "@/lib/itemKey";
import {
  ItemGroup,
  RunSheetRawMonthPayload,
  RunSheetShiftLineBreakdown,
} from "@/types";

interface DbShiftItemProdRow {
  log_date: string;
  shift: string | null;
  line: string | null;
  item_key: string | null;
  item_code: string | null;
  item_name: string | null;
  total_production: number | null;
}

interface DbOpeningStockRow {
  item_key?: string | null;
  item_name?: string | null;
  opening_stock?: number | null;
}

interface DbDailyDispatchRow {
  dispatch_date?: string | null;
  item_key?: string | null;
  item_name?: string | null;
  dispatch_qty?: number | null;
}

function parseMonthKey(monthKey: string): {
  validMonthKey: string;
  year: number;
  month: number;
  daysInMonth: number;
  dates: string[];
  firstDate: string;
  lastDate: string;
} {
  const trimmed = (monthKey || "").trim();
  const match = /^(\d{4})-(\d{2})$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid month format "${monthKey}". Expected YYYY-MM.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12) {
    throw new Error(`Invalid month value "${monthKey}".`);
  }

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, "0");
  const yyyy = String(year).padStart(4, "0");
  const validMonthKey = `${yyyy}-${mm}`;
  const dates: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    dates.push(`${validMonthKey}-${String(d).padStart(2, "0")}`);
  }

  return {
    validMonthKey,
    year,
    month,
    daysInMonth,
    dates,
    firstDate: dates[0],
    lastDate: dates[dates.length - 1],
  };
}

function getPreviousMonthKey(monthKey: string): string {
  const { year, month } = parseMonthKey(monthKey);
  const d = new Date(Date.UTC(year, month - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function fetchPaginated<T>(
  buildQuery: (
    from: number,
    to: number
  ) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const PAGE_SIZE = 1000;
  const MAX_PAGES = 50;
  let offset = 0;
  const rows: T[] = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await buildQuery(offset, offset + PAGE_SIZE - 1);
    if (error) {
      throw new Error(error.message);
    }
    const chunk = (data as T[]) || [];
    rows.push(...chunk);
    if (chunk.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return rows;
}

export async function getMonthlyRunSheet(
  monthKey: string
): Promise<RunSheetRawMonthPayload> {
  const { validMonthKey, daysInMonth, dates, firstDate, lastDate } =
    parseMonthKey(monthKey);
  const supabase = createAdminClient();
  const masterData = await getMasterData();
  const activeGroups = (masterData.itemGroups || []).filter(
    (g) => g.isActive !== false && (g.orderQty || 0) > 0
  );
  let prodQueryStart = firstDate;
  for (const g of activeGroups) {
    if (g.orderStartDate && g.orderStartDate < prodQueryStart) {
      prodQueryStart = g.orderStartDate;
    }
  }

  const [
    itemProdRows,
    openingRows,
    dispatchRows,
    openingSchemaCheck,
    dispatchSchemaCheck,
  ] = await Promise.all([
    fetchPaginated<DbShiftItemProdRow>((from, to) =>
      supabase
        .from("shift_item_production")
        .select(
          "log_date, shift, line, item_key, item_code, item_name, total_production"
        )
        .gte("log_date", prodQueryStart)
        .lte("log_date", lastDate)
        .order("log_date", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
    ),
    fetchPaginated<DbOpeningStockRow>((from, to) =>
      supabase
        .from("run_sheet_opening_stock")
        .select("*")
        .eq("month_key", validMonthKey)
        .order("id", { ascending: true })
        .range(from, to)
    ),
    fetchPaginated<DbDailyDispatchRow>((from, to) =>
      supabase
        .from("run_sheet_daily_dispatches")
        .select("*")
        .gte("dispatch_date", firstDate)
        .lte("dispatch_date", lastDate)
        .order("dispatch_date", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
    ),
    supabase.from("run_sheet_opening_stock").select("item_key").limit(0),
    supabase.from("run_sheet_daily_dispatches").select("item_key").limit(0),
  ]);

  const schemaErrors: string[] = [];
  if (openingSchemaCheck.error) {
    schemaErrors.push(`run_sheet_opening_stock: ${openingSchemaCheck.error.message}`);
  }
  if (dispatchSchemaCheck.error) {
    schemaErrors.push(`run_sheet_daily_dispatches: ${dispatchSchemaCheck.error.message}`);
  }
  const schemaError =
    schemaErrors.length > 0
      ? `Run Sheet DB tables need the item_key migration before saving Opening Stock / Dispatches (${schemaErrors.join(" | ")}).`
      : null;

  const prodByItemDate: Record<string, number> = {};
  const breakdownAcc: Record<string, Map<string, RunSheetShiftLineBreakdown>> =
    {};
  const itemMetaMap = new Map<
    string,
    { itemKey: string; itemCode: string; itemName: string }
  >();

  const upsertMeta = (
    itemKey: string,
    itemCode?: string | null,
    itemName?: string | null
  ) => {
    if (!itemKey) return;
    const cleanCode = (itemCode || "").trim();
    const cleanName = (itemName || "").trim();
    const prev = itemMetaMap.get(itemKey);
    if (!prev) {
      itemMetaMap.set(itemKey, {
        itemKey,
        itemCode: cleanCode,
        itemName: cleanName || cleanCode || itemKey,
      });
    } else {
      itemMetaMap.set(itemKey, {
        itemKey,
        itemCode: prev.itemCode || cleanCode,
        itemName:
          prev.itemName && prev.itemName !== prev.itemKey
            ? prev.itemName
            : cleanName || prev.itemName || cleanCode || itemKey,
      });
    }
  };

  const groupById = new Map<number, ItemGroup>();
  for (const g of activeGroups) {
    groupById.set(g.id, g);
  }
  const canonicalLookup = buildCanonicalItemLookup(
    masterData.items || [],
    [],
    masterData.itemGroups || []
  );
  const orderProgressByItemKey: Record<string, number> = {};

  for (const row of itemProdRows) {
    const logDate = (row.log_date || "").trim();
    if (!logDate) continue;
    const itemKey = (
      row.item_key || buildCanonicalItemKey(row.item_code, row.item_name)
    )
      .trim()
      .toLowerCase();
    if (!itemKey) continue;

    const qty = Math.max(0, Math.round(Number(row.total_production) || 0));

    // Accumulate blanket-order progress from order_start_date..lastDate
    if (qty > 0 && activeGroups.length > 0) {
      const resolved = resolveCanonicalItem(
        {
          itemKey: row.item_key,
          itemCode: row.item_code,
          itemName: row.item_name,
        },
        canonicalLookup
      );
      const gid = resolved?.itemGroupId ?? null;
      const grp = gid != null ? groupById.get(gid) : undefined;
      if (grp) {
        const effStart = grp.orderStartDate || firstDate;
        if (logDate >= effStart && logDate <= lastDate) {
          orderProgressByItemKey[itemKey] =
            (orderProgressByItemKey[itemKey] || 0) + qty;
        }
      }
    }

    // Only include viewed month rows in Run Sheet daily cells & extraItems
    if (logDate < firstDate || logDate > lastDate) continue;

    upsertMeta(itemKey, row.item_code, row.item_name);

    const cellKey = `${itemKey}__${logDate}`;
    prodByItemDate[cellKey] = (prodByItemDate[cellKey] || 0) + qty;

    if (qty > 0) {
      const shift = (row.shift || "").trim();
      const line = (row.line || "").trim();
      const bdKey = `${line}::${shift}`;
      if (!breakdownAcc[cellKey]) {
        breakdownAcc[cellKey] = new Map<string, RunSheetShiftLineBreakdown>();
      }
      const existingBd = breakdownAcc[cellKey].get(bdKey);
      if (existingBd) {
        existingBd.qty += qty;
      } else {
        breakdownAcc[cellKey].set(bdKey, { shift, line, qty });
      }
    }
  }

  const breakdownByItemDate: Record<string, RunSheetShiftLineBreakdown[]> = {};
  for (const [cellKey, map] of Object.entries(breakdownAcc)) {
    breakdownByItemDate[cellKey] = Array.from(map.values()).sort((a, b) => {
      const lCmp = a.line.localeCompare(b.line);
      if (lCmp !== 0) return lCmp;
      return a.shift.localeCompare(b.shift);
    });
  }

  const openingStockByItem: Record<string, number> = {};
  for (const row of openingRows) {
    if (!row.item_key && !row.item_name) continue;
    const itemKey = (
      row.item_key || buildCanonicalItemKey("", row.item_name)
    )
      .trim()
      .toLowerCase();
    if (!itemKey) continue;
    upsertMeta(itemKey, "", row.item_name);
    openingStockByItem[itemKey] = Math.max(
      0,
      Math.round(Number(row.opening_stock) || 0)
    );
  }

  const dispatchByItemDate: Record<string, number> = {};
  for (const row of dispatchRows) {
    if (!row.item_key && !row.item_name) continue;
    const itemKey = (
      row.item_key || buildCanonicalItemKey("", row.item_name)
    )
      .trim()
      .toLowerCase();
    const dispatchDate = (row.dispatch_date || "").trim();
    if (!itemKey || !dispatchDate) continue;
    upsertMeta(itemKey, "", row.item_name);
    const cellKey = `${itemKey}__${dispatchDate}`;
    dispatchByItemDate[cellKey] =
      (dispatchByItemDate[cellKey] || 0) +
      Math.max(0, Math.round(Number(row.dispatch_qty) || 0));
  }

  return {
    monthKey: validMonthKey,
    daysInMonth,
    dates,
    prodByItemDate,
    breakdownByItemDate,
    openingStockByItem,
    dispatchByItemDate,
    extraItems: Array.from(itemMetaMap.values()),
    orderProgressByItemKey,
    schemaError,
  };
}

export async function saveRunSheetUpdates(payload: {
  monthKey: string;
  openingStocks: Array<{
    itemKey: string;
    itemName: string;
    openingStock: number;
  }>;
  dispatches: Array<{
    dispatchDate: string;
    itemKey: string;
    itemName: string;
    dispatchQty: number;
  }>;
}): Promise<{
  success: boolean;
  savedOpeningCount: number;
  savedDispatchCount: number;
}> {
  const { validMonthKey } = parseMonthKey(payload.monthKey);
  const supabase = createAdminClient();
  const nowIso = new Date().toISOString();

  const openingDedupMap = new Map<
    string,
    {
      month_key: string;
      item_key: string;
      item_name: string;
      opening_stock: number;
      updated_at: string;
    }
  >();
  for (const item of payload.openingStocks || []) {
    const itemKey = (item.itemKey || "").trim().toLowerCase();
    if (!itemKey) continue;
    openingDedupMap.set(itemKey, {
      month_key: validMonthKey,
      item_key: itemKey,
      item_name: (item.itemName || item.itemKey || "").trim(),
      opening_stock: Math.max(0, Math.round(Number(item.openingStock) || 0)),
      updated_at: nowIso,
    });
  }
  const openingRowsToUpsert = Array.from(openingDedupMap.values());

  const dispatchDedupMap = new Map<
    string,
    {
      dispatch_date: string;
      item_key: string;
      item_name: string;
      dispatch_qty: number;
      updated_at: string;
    }
  >();
  for (const item of payload.dispatches || []) {
    const dispatchDate = (item.dispatchDate || "").trim();
    const itemKey = (item.itemKey || "").trim().toLowerCase();
    if (!itemKey || !/^\d{4}-\d{2}-\d{2}$/.test(dispatchDate)) continue;
    dispatchDedupMap.set(`${dispatchDate}__${itemKey}`, {
      dispatch_date: dispatchDate,
      item_key: itemKey,
      item_name: (item.itemName || item.itemKey || "").trim(),
      dispatch_qty: Math.max(0, Math.round(Number(item.dispatchQty) || 0)),
      updated_at: nowIso,
    });
  }
  const dispatchRowsToUpsert = Array.from(dispatchDedupMap.values());

  const tasks: Array<PromiseLike<void>> = [];

  if (openingRowsToUpsert.length > 0) {
    tasks.push(
      supabase
        .from("run_sheet_opening_stock")
        .upsert(openingRowsToUpsert, { onConflict: "month_key,item_key" })
        .then((res) => {
          if (res.error) throw new Error(res.error.message);
        })
    );
  }

  if (dispatchRowsToUpsert.length > 0) {
    tasks.push(
      supabase
        .from("run_sheet_daily_dispatches")
        .upsert(dispatchRowsToUpsert, {
          onConflict: "dispatch_date,item_key",
        })
        .then((res) => {
          if (res.error) throw new Error(res.error.message);
        })
    );
  }

  await Promise.all(tasks);

  return {
    success: true,
    savedOpeningCount: openingRowsToUpsert.length,
    savedDispatchCount: dispatchRowsToUpsert.length,
  };
}

export async function carryOverPreviousMonthStock(
  targetMonthKey: string
): Promise<{
  prevMonthKey: string;
  closingStockByItem: Record<string, number>;
}> {
  const prevMonthKey = getPreviousMonthKey(targetMonthKey);
  const prevData = await getMonthlyRunSheet(prevMonthKey);

  const prodByItem: Record<string, number> = {};
  for (const [k, qty] of Object.entries(prevData.prodByItemDate)) {
    const sepIdx = k.lastIndexOf("__");
    const itemKey = sepIdx >= 0 ? k.slice(0, sepIdx) : k;
    if (itemKey) {
      prodByItem[itemKey] = (prodByItem[itemKey] || 0) + qty;
    }
  }

  const dispByItem: Record<string, number> = {};
  for (const [k, qty] of Object.entries(prevData.dispatchByItemDate)) {
    const sepIdx = k.lastIndexOf("__");
    const itemKey = sepIdx >= 0 ? k.slice(0, sepIdx) : k;
    if (itemKey) {
      dispByItem[itemKey] = (dispByItem[itemKey] || 0) + qty;
    }
  }

  const allItemKeys = new Set<string>([
    ...Object.keys(prevData.openingStockByItem),
    ...Object.keys(prodByItem),
    ...Object.keys(dispByItem),
  ]);

  const closingStockByItem: Record<string, number> = {};
  for (const itemKey of allItemKeys) {
    const open = prevData.openingStockByItem[itemKey] || 0;
    const prod = prodByItem[itemKey] || 0;
    const disp = dispByItem[itemKey] || 0;
    closingStockByItem[itemKey] = Math.max(0, open + prod - disp);
  }

  return {
    prevMonthKey,
    closingStockByItem,
  };
}
