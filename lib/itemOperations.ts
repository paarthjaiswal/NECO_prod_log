import { ItemGroup, ItemMaster, SalesCategory } from "@/types";
import { normalizeItemText, sanitizeDisplayItemCode } from "@/lib/itemKey";

export interface GroupedMasterItemOperation {
  id: string;
  rowId: string;
  name: string;
  isLegacyCombined: boolean;
}

export interface GroupedMasterItem {
  canonicalKey: string;
  name: string;
  code: string;
  itemGroupId: number | null;
  itemGroupName: string | null;
  salesCategory: SalesCategory | null;
  salesPlanLabel: string | null;
  machiningRate: number;
  sellingRate: number;
  salesRemarks: string | null;
  rowIds: string[];
  operations: GroupedMasterItemOperation[];
}

/**
 * Splits a raw operation string ONLY on comma (`,`), semicolon (`;`), or newline (`\n`).
 * Preserves `/`, `+`, `&`, and `-` inside single operation names (e.g. "Valve Seat / Guide", "Drill + Tap").
 * Deduplicates case-insensitively while preserving order.
 */
export function parseOperationsList(
  rawOperation: string | null | undefined
): string[] {
  const raw = String(rawOperation || "");
  if (!raw.trim()) return [];

  const segments = raw.split(/[,;\n]+/);
  const seen = new Set<string>();
  const result: string[] = [];

  for (const seg of segments) {
    const clean = seg.trim().replace(/\s+/g, " ");
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(clean);
    }
  }

  return result;
}

/**
 * Consolidates `public.items` rows so every physical item appears strictly once
 * with all sibling row IDs, metadata, and parsed deduplicated operations nested underneath.
 */
export function groupMasterItems(
  items: ItemMaster[] | null | undefined,
  itemGroups: ItemGroup[] | null | undefined = []
): GroupedMasterItem[] {
  if (!items || items.length === 0) return [];

  const groupNameById = new Map<number, string>();
  for (const g of itemGroups || []) {
    if (g && typeof g.id === "number" && g.name) {
      groupNameById.set(g.id, g.name);
    }
  }

  interface MutableBucket {
    canonicalKey: string;
    name: string;
    code: string;
    itemGroupId: number | null;
    itemGroupName: string | null;
    salesCategory: SalesCategory | null;
    salesPlanLabel: string | null;
    machiningRate: number;
    sellingRate: number;
    salesRemarks: string | null;
    rowIds: string[];
    rowIdSet: Set<string>;
    opSeen: Set<string>;
    operations: GroupedMasterItemOperation[];
  }

  const buckets = new Map<string, MutableBucket>();
  const codeToBucketKey = new Map<string, string>();

  for (const it of items) {
    if (!it) continue;
    const rawName = String(it.itemName || "").trim().replace(/\s+/g, " ");
    const cleanCode = sanitizeDisplayItemCode(it.itemCode, it.id);
    const normName = normalizeItemText(rawName);
    const normCode = normalizeItemText(cleanCode);

    let bucketKey = normName || normCode || String(it.id || "").trim();
    if (!bucketKey) continue;

    // If an item name wasn't matched directly but shares an explicit clean code, merge under that bucket
    if (!buckets.has(bucketKey) && normCode && codeToBucketKey.has(normCode) && !normName) {
      bucketKey = codeToBucketKey.get(normCode)!;
    }

    const rowGroupId =
      typeof it.itemGroupId === "number" && it.itemGroupId > 0
        ? it.itemGroupId
        : null;
    const rowGroupName =
      rowGroupId !== null
        ? groupNameById.get(rowGroupId) || it.itemGroupName || null
        : null;
    const rowCategory: SalesCategory | null =
      it.salesCategory === "domestic" || it.salesCategory === "export"
        ? it.salesCategory
        : null;
    const rowSalesLabel = (it.salesPlanLabel || "").trim() || null;
    const rowSalesRemarks = (it.salesRemarks || "").trim() || null;
    const rowMachiningRate = Math.max(0, Number(it.machiningRate ?? 0) || 0);
    const rowSellingRate = Math.max(0, Number(it.sellingRate ?? 0) || 0);

    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        canonicalKey: bucketKey,
        name: rawName || cleanCode || bucketKey,
        code: cleanCode,
        itemGroupId: rowGroupId,
        itemGroupName: rowGroupName,
        salesCategory: rowCategory,
        salesPlanLabel: rowSalesLabel,
        machiningRate: rowMachiningRate,
        sellingRate: rowSellingRate,
        salesRemarks: rowSalesRemarks,
        rowIds: [],
        rowIdSet: new Set<string>(),
        opSeen: new Set<string>(),
        operations: [],
      };
      buckets.set(bucketKey, bucket);
    } else {
      if (!bucket.code && cleanCode) {
        bucket.code = cleanCode;
      }
      if (!bucket.name && rawName) {
        bucket.name = rawName;
      }
      if (bucket.itemGroupId === null && rowGroupId !== null) {
        bucket.itemGroupId = rowGroupId;
        bucket.itemGroupName = rowGroupName;
      }
      if (!bucket.salesCategory && rowCategory) {
        bucket.salesCategory = rowCategory;
      }
      if (!bucket.salesPlanLabel && rowSalesLabel) {
        bucket.salesPlanLabel = rowSalesLabel;
      }
      if (!bucket.salesRemarks && rowSalesRemarks) {
        bucket.salesRemarks = rowSalesRemarks;
      }
      if (rowMachiningRate > bucket.machiningRate) {
        bucket.machiningRate = rowMachiningRate;
      }
      if (rowSellingRate > bucket.sellingRate) {
        bucket.sellingRate = rowSellingRate;
      }
    }

    if (normCode && !codeToBucketKey.has(normCode)) {
      codeToBucketKey.set(normCode, bucketKey);
    }

    const cleanRowId = String(it.id || "").trim();
    if (cleanRowId && !bucket.rowIdSet.has(cleanRowId)) {
      bucket.rowIdSet.add(cleanRowId);
      bucket.rowIds.push(cleanRowId);
    }

    const rawOpString = String(it.operation || "");
    const parsedOps = parseOperationsList(rawOpString);
    const isLegacyCombined =
      parsedOps.length > 1 ||
      (parsedOps.length > 0 && /[,;\n]/.test(rawOpString));

    parsedOps.forEach((opName, idx) => {
      const opKey = opName.toLowerCase();
      if (bucket.opSeen.has(opKey)) return;
      bucket.opSeen.add(opKey);
      bucket.operations.push({
        id: isLegacyCombined ? `${cleanRowId || bucketKey}::${idx}` : cleanRowId || `${bucketKey}::${idx}`,
        rowId: cleanRowId,
        name: opName,
        isLegacyCombined,
      });
    });
  }

  return Array.from(buckets.values())
    .map((b) => ({
      canonicalKey: b.canonicalKey,
      name: b.name,
      code: b.code,
      itemGroupId: b.itemGroupId,
      itemGroupName: b.itemGroupName,
      salesCategory: b.salesCategory,
      salesPlanLabel: b.salesPlanLabel,
      machiningRate: b.machiningRate,
      sellingRate: b.sellingRate,
      salesRemarks: b.salesRemarks,
      rowIds: b.rowIds,
      operations: b.operations,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
