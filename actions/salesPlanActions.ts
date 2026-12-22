"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { createAdminClient } from "@/utils/supabase/server";
import { getMasterData } from "@/actions/shiftActions";
import { normalizeItemText, sanitizeDisplayItemCode } from "@/lib/itemKey";
import { SalesCategory, SalesPlanSummaryRow } from "@/types";

interface RpcSalesPlanRow {
  item_id: string;
  item_name: string;
  sales_plan_label: string | null;
  sales_category: string | null;
  sales_remarks: string | null;
  pre_qc_qty: number | string | null;
  machining_rate: number | string | null;
  selling_rate: number | string | null;
  total_revenue: number | string | null;
  total_sale_value: number | string | null;
}

function isValidIsoDate(val?: string | null): val is string {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val.trim()));
}

function roundMoney(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Number(num.toFixed(2));
}

function normalizeSalesCategory(val?: string | null): SalesCategory | null {
  const clean = (val || "").trim().toLowerCase();
  if (clean === "domestic") return "domestic";
  if (clean === "export") return "export";
  return null;
}

export async function getSalesPlanSummary(
  startDate: string,
  endDate: string
): Promise<{
  rows: SalesPlanSummaryRow[];
  startDate: string;
  endDate: string;
  schemaError?: string | null;
}> {
  const cleanStart = isValidIsoDate(startDate) ? startDate.trim() : "";
  const cleanEnd = isValidIsoDate(endDate) ? endDate.trim() : cleanStart;
  if (!cleanStart || !cleanEnd) {
    return {
      rows: [],
      startDate: cleanStart,
      endDate: cleanEnd,
      schemaError: "Please select a valid Start Date and End Date.",
    };
  }

  const normalizedStart = cleanStart <= cleanEnd ? cleanStart : cleanEnd;
  const normalizedEnd = cleanStart <= cleanEnd ? cleanEnd : cleanStart;

  const supabase = createAdminClient();
  const [rpcRes, masterData] = await Promise.all([
    supabase.rpc("get_sales_plan_summary", {
      p_start_date: normalizedStart,
      p_end_date: normalizedEnd,
    }),
    getMasterData(),
  ]);

  if (rpcRes.error) {
    const msg = rpcRes.error.message || "Failed to load Sales Plan summary.";
    const isMissingMigration =
      /get_sales_plan_summary|sales_category|sales_plan_label|machining_rate|selling_rate|sales_remarks|does not exist|schema cache/i.test(
        msg
      );
    if (isMissingMigration) {
      return {
        rows: [],
        startDate: normalizedStart,
        endDate: normalizedEnd,
        schemaError: `Database migration required for Sales Plan (columns + get_sales_plan_summary RPC): ${msg}`,
      };
    }
    throw new Error(msg);
  }

  const codeById = new Map<string, string>();
  const codeByNormName = new Map<string, string>();
  const groupById = new Map<string, string>();
  const groupByNormName = new Map<string, string>();

  for (const it of masterData.items || []) {
    const cleanCode = sanitizeDisplayItemCode(it.itemCode, it.id);
    const normName = normalizeItemText(it.itemName);
    if (it.id) {
      if (cleanCode && !codeById.has(it.id)) codeById.set(it.id, cleanCode);
      if (it.itemGroupName && !groupById.has(it.id)) {
        groupById.set(it.id, it.itemGroupName);
      }
    }
    if (normName) {
      if (cleanCode && !codeByNormName.has(normName)) {
        codeByNormName.set(normName, cleanCode);
      }
      if (it.itemGroupName && !groupByNormName.has(normName)) {
        groupByNormName.set(normName, it.itemGroupName);
      }
    }
  }

  const rows: SalesPlanSummaryRow[] = ((rpcRes.data as RpcSalesPlanRow[]) || []).map(
    (r) => {
      const itemName = String(r.item_name || "").trim();
      const normName = normalizeItemText(itemName);
      const itemCode =
        codeById.get(r.item_id) || codeByNormName.get(normName) || "";
      const itemGroupName =
        groupById.get(r.item_id) || groupByNormName.get(normName) || null;
      const preQcQty = Math.max(0, Math.round(Number(r.pre_qc_qty) || 0));
      const machiningRate = roundMoney(r.machining_rate);
      const sellingRate = roundMoney(r.selling_rate);
      const totalRevenue = roundMoney(r.total_revenue);
      const totalSaleValue = roundMoney(r.total_sale_value);

      return {
        itemId: String(r.item_id),
        itemCode,
        itemName,
        salesPlanLabel: r.sales_plan_label?.trim() || null,
        salesCategory: normalizeSalesCategory(r.sales_category),
        salesRemarks: r.sales_remarks?.trim() || null,
        itemGroupName,
        preQcQty,
        machiningRate,
        sellingRate,
        totalRevenue,
        totalSaleValue,
      };
    }
  );

  return {
    rows,
    startDate: normalizedStart,
    endDate: normalizedEnd,
    schemaError: null,
  };
}

export async function updateItemRates(payload: {
  itemId: string;
  itemName?: string;
  machiningRate: number;
  sellingRate: number;
  salesCategory?: SalesCategory | null;
  salesRemarks?: string | null;
  salesPlanLabel?: string | null;
}): Promise<{
  success: true;
  machiningRate: number;
  sellingRate: number;
  salesCategory: SalesCategory | null;
  salesRemarks: string | null;
  salesPlanLabel?: string | null;
}> {
  if (process.env.NEXT_PUBLIC_READ_ONLY === "true") {
    throw new Error("Application is in read-only mode. Sales Plan edits are disabled.");
  }

  const itemId = String(payload.itemId || "").trim();
  const normTargetName = normalizeItemText(payload.itemName);
  if (!itemId && !normTargetName) {
    throw new Error("Item identifier is required to update rates.");
  }

  const rawMachining = Number(payload.machiningRate);
  const rawSelling = Number(payload.sellingRate);
  if (!Number.isFinite(rawMachining) || rawMachining < 0) {
    throw new Error("Machining rate must be a non-negative number.");
  }
  if (!Number.isFinite(rawSelling) || rawSelling < 0) {
    throw new Error("Selling rate must be a non-negative number.");
  }

  const machiningRate = roundMoney(rawMachining);
  const sellingRate = roundMoney(rawSelling);
  const salesCategory = normalizeSalesCategory(payload.salesCategory);
  const salesRemarks = (payload.salesRemarks || "").trim() || null;

  const supabase = createAdminClient();
  const { data: allItems, error: fetchErr } = await supabase
    .from("items")
    .select("id, item_name");
  if (fetchErr) throw new Error(fetchErr.message);

  const rows = (allItems as Array<{ id: string; item_name?: string | null }>) || [];
  const matchedDirect = rows.find((r) => r.id === itemId);
  const resolvedNormName =
    normalizeItemText(matchedDirect?.item_name) || normTargetName;

  const targetIds = rows
    .filter(
      (r) =>
        r.id === itemId ||
        (resolvedNormName && normalizeItemText(r.item_name) === resolvedNormName)
    )
    .map((r) => r.id);

  if (targetIds.length === 0) {
    throw new Error("Matching item not found in public.items.");
  }

  const updatePayload: Record<string, unknown> = {
    machining_rate: machiningRate,
    selling_rate: sellingRate,
  };
  if (payload.salesCategory !== undefined) {
    updatePayload.sales_category = salesCategory;
  }
  if (payload.salesRemarks !== undefined) {
    updatePayload.sales_remarks = salesRemarks;
  }
  if (payload.salesPlanLabel !== undefined) {
    updatePayload.sales_plan_label =
      (payload.salesPlanLabel || "").trim() || null;
  }

  const { error: updateErr } = await supabase
    .from("items")
    .update(updatePayload)
    .in("id", targetIds);

  if (updateErr) throw new Error(updateErr.message);

  revalidateTag("master-data");
  revalidatePath("/");
  revalidatePath("/analytics/sales-plan");
  revalidatePath("/master-data/items");

  return {
    success: true,
    machiningRate,
    sellingRate,
    salesCategory,
    salesRemarks,
    salesPlanLabel:
      payload.salesPlanLabel !== undefined
        ? (payload.salesPlanLabel || "").trim() || null
        : undefined,
  };
}
