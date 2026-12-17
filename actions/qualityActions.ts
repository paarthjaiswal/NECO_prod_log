"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/utils/supabase/server";
import { buildCanonicalItemKey } from "@/services/storageService";
import {
  QcBatchInspection,
  QcBatchStatus,
  QcBatchViewModel,
  QcCandidateMachineOp,
  QcDefectAttribution,
  QcDefectReason,
  QcDefectType,
  QcInspector,
} from "@/types";

interface DbShiftItemProdLight {
  id: string;
  log_date: string;
  shift: string;
  line: string;
  item_key: string;
  item_id: string | null;
  item_code: string | null;
  item_name: string | null;
  total_production: number | null;
  remarks: string | null;
}

interface DbQcBatchInspectionRow {
  id: string;
  batch_id: string;
  log_date: string;
  shift: string;
  line: string;
  item_key: string;
  item_id: string | null;
  item_code: string | null;
  item_name: string | null;
  batch_qty: number | null;
  inspected_qty: number | null;
  passed_qty: number | null;
  rework_qty: number | null;
  scrap_qty: number | null;
  status: string | null;
  inspector_name: string | null;
  remarks: string | null;
  inspected_at?: string | null;
  updated_at?: string | null;
}

interface DbQcDefectAttributionRow {
  id: string;
  inspection_id: string;
  batch_id: string;
  log_date: string;
  shift: string;
  line: string;
  item_key: string;
  item_name: string | null;
  shift_log_id: string | null;
  machine_id: string | null;
  machine_name: string | null;
  operation: string | null;
  operator_name: string | null;
  defect_type: string | null;
  defect_qty: number | null;
  defect_reason: string | null;
  is_cross_shift: boolean | null;
  defect_group_id?: string | null;
  group_order?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

interface DbShiftLogLightRow {
  id: string;
  log_date: string;
  shift: string;
  line: string;
  machine_id: string | null;
  machine_name: string | null;
  item_id: string | null;
  item_name: string | null;
  operation: string | null;
  operator_name: string | null;
  actual_output: number | null;
}

function normalizeStatus(raw?: string | null): QcBatchStatus {
  const s = (raw || "").trim().toLowerCase();
  if (s === "completed") return "completed";
  if (s === "in_progress") return "in_progress";
  return "pending";
}

function normalizeDefectType(raw?: string | null): QcDefectType {
  return (raw || "").trim().toLowerCase() === "scrap" ? "scrap" : "rework";
}

function extractShiftCode(raw?: string | null): string {
  const s = (raw || "").trim();
  const m = s.match(/^(Shift\s+[A-Za-z0-9]+)/i);
  return (m ? m[1] : s).toLowerCase();
}

function mapInspectionRow(r: DbQcBatchInspectionRow): QcBatchInspection {
  return {
    id: r.id,
    batchId: r.batch_id,
    logDate: r.log_date,
    shift: r.shift,
    line: r.line,
    itemKey: r.item_key,
    itemId: r.item_id,
    itemCode: r.item_code || "",
    itemName: r.item_name || "",
    batchQty: Math.max(0, Number(r.batch_qty) || 0),
    inspectedQty: Math.max(0, Number(r.inspected_qty) || 0),
    passedQty: Math.max(0, Number(r.passed_qty) || 0),
    reworkQty: Math.max(0, Number(r.rework_qty) || 0),
    scrapQty: Math.max(0, Number(r.scrap_qty) || 0),
    status: normalizeStatus(r.status),
    inspectorName: (r.inspector_name || "").trim(),
    remarks: r.remarks || "",
    inspectedAt: r.inspected_at || null,
    updatedAt: r.updated_at || null,
  };
}

function mapAttributionRow(r: DbQcDefectAttributionRow): QcDefectAttribution {
  return {
    id: r.id,
    inspectionId: r.inspection_id,
    batchId: r.batch_id,
    logDate: r.log_date,
    shift: r.shift,
    line: r.line,
    itemKey: r.item_key,
    itemName: r.item_name || "",
    shiftLogId: r.shift_log_id || null,
    machineId: r.machine_id || null,
    machineName: r.machine_name || "",
    operation: r.operation || "",
    operatorName: r.operator_name || "",
    defectType: normalizeDefectType(r.defect_type),
    defectQty: Math.max(0, Number(r.defect_qty) || 0),
    defectReason: r.defect_reason || "",
    isCrossShift: Boolean(r.is_cross_shift),
    defectGroupId: r.defect_group_id || null,
    groupOrder: Math.max(1, Number(r.group_order) || 1),
    createdAt: r.created_at || undefined,
    updatedAt: r.updated_at || undefined,
  };
}

interface DbQcInspectorRow {
  id: number;
  name: string;
  is_active: boolean | null;
  created_at?: string | null;
}

interface DbQcDefectReasonRow {
  id: number;
  name: string;
  is_active: boolean | null;
  created_at?: string | null;
}

export async function getQcReferenceLists(): Promise<{
  inspectors: QcInspector[];
  defectReasons: QcDefectReason[];
}> {
  const supabase = createAdminClient();
  const [inspRes, reasonRes] = await Promise.all([
    supabase
      .from("qc_inspectors")
      .select("id, name, is_active, created_at")
      .neq("is_active", false)
      .order("name", { ascending: true }),
    supabase
      .from("qc_defect_reasons")
      .select("id, name, is_active, created_at")
      .neq("is_active", false)
      .order("name", { ascending: true }),
  ]);

  if (inspRes.error) {
    console.warn("Failed fetching qc_inspectors:", inspRes.error.message);
  }
  if (reasonRes.error) {
    console.warn("Failed fetching qc_defect_reasons:", reasonRes.error.message);
  }

  return {
    inspectors: ((inspRes.data as DbQcInspectorRow[]) || []).map((r) => ({
      id: r.id,
      name: (r.name || "").trim(),
      isActive: r.is_active !== false,
      createdAt: r.created_at || undefined,
    })),
    defectReasons: ((reasonRes.data as DbQcDefectReasonRow[]) || []).map((r) => ({
      id: r.id,
      name: (r.name || "").trim(),
      isActive: r.is_active !== false,
      createdAt: r.created_at || undefined,
    })),
  };
}

export async function addQcInspector(name: string): Promise<QcInspector> {
  const clean = (name || "").trim();
  if (!clean) {
    throw new Error("Inspector name cannot be empty.");
  }
  const supabase = createAdminClient();

  const { data: existingRows } = await supabase
    .from("qc_inspectors")
    .select("id, name, is_active, created_at");

  const match = ((existingRows as DbQcInspectorRow[]) || []).find(
    (r) => (r.name || "").trim().toLowerCase() === clean.toLowerCase()
  );

  if (match) {
    if (match.is_active === false) {
      await supabase
        .from("qc_inspectors")
        .update({ is_active: true })
        .eq("id", match.id);
    }
    return {
      id: match.id,
      name: (match.name || clean).trim(),
      isActive: true,
      createdAt: match.created_at || undefined,
    };
  }

  const { data, error } = await supabase
    .from("qc_inspectors")
    .insert({ name: clean, is_active: true })
    .select("id, name, is_active, created_at")
    .single();

  if (error || !data) {
    throw new Error(error?.message || "Failed to add QC Inspector.");
  }

  const row = data as DbQcInspectorRow;
  return {
    id: row.id,
    name: (row.name || clean).trim(),
    isActive: row.is_active !== false,
    createdAt: row.created_at || undefined,
  };
}

export async function addQcDefectReason(name: string): Promise<QcDefectReason> {
  const clean = (name || "").trim();
  if (!clean) {
    throw new Error("Defect reason cannot be empty.");
  }
  const supabase = createAdminClient();

  const { data: existingRows } = await supabase
    .from("qc_defect_reasons")
    .select("id, name, is_active, created_at");

  const match = ((existingRows as DbQcDefectReasonRow[]) || []).find(
    (r) => (r.name || "").trim().toLowerCase() === clean.toLowerCase()
  );

  if (match) {
    if (match.is_active === false) {
      await supabase
        .from("qc_defect_reasons")
        .update({ is_active: true })
        .eq("id", match.id);
    }
    return {
      id: match.id,
      name: (match.name || clean).trim(),
      isActive: true,
      createdAt: match.created_at || undefined,
    };
  }

  const { data, error } = await supabase
    .from("qc_defect_reasons")
    .insert({ name: clean, is_active: true })
    .select("id, name, is_active, created_at")
    .single();

  if (error || !data) {
    throw new Error(error?.message || "Failed to add defect reason.");
  }

  const row = data as DbQcDefectReasonRow;
  return {
    id: row.id,
    name: (row.name || clean).trim(),
    isActive: row.is_active !== false,
    createdAt: row.created_at || undefined,
  };
}

async function fetchPaginated<T>(
  buildQuery: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>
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

export async function getQualityBatchesForRange(
  fromDate: string,
  toDate: string
): Promise<QcBatchViewModel[]> {
  if (!fromDate || !toDate) return [];
  const supabase = createAdminClient();

  const [prodRows, inspectionRows, attributionRows, shiftLogRows] =
    await Promise.all([
      fetchPaginated<DbShiftItemProdLight>((from, to) =>
        supabase
          .from("shift_item_production")
          .select(
            "id, log_date, shift, line, item_key, item_id, item_code, item_name, total_production, remarks"
          )
          .gte("log_date", fromDate)
          .lte("log_date", toDate)
          .gt("total_production", 0)
          .order("log_date", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to)
      ).catch((err) => {
        console.error("Failed fetching shift_item_production:", err);
        return [] as DbShiftItemProdLight[];
      }),

      fetchPaginated<DbQcBatchInspectionRow>((from, to) =>
        supabase
          .from("qc_batch_inspections")
          .select("*")
          .gte("log_date", fromDate)
          .lte("log_date", toDate)
          .order("id", { ascending: true })
          .range(from, to)
      ).catch((err) => {
        console.error("Failed fetching qc_batch_inspections:", err);
        return [] as DbQcBatchInspectionRow[];
      }),

      fetchPaginated<DbQcDefectAttributionRow>((from, to) =>
        supabase
          .from("qc_defect_attributions")
          .select("*")
          .gte("log_date", fromDate)
          .lte("log_date", toDate)
          .order("group_order", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to)
      ).catch((err) => {
        console.error("Failed fetching qc_defect_attributions:", err);
        return [] as DbQcDefectAttributionRow[];
      }),

      fetchPaginated<DbShiftLogLightRow>((from, to) =>
        supabase
          .from("shift_logs")
          .select(
            "id, log_date, shift, line, machine_id, machine_name, item_id, item_name, operation, operator_name, actual_output"
          )
          .gte("log_date", fromDate)
          .lte("log_date", toDate)
          .order("id", { ascending: true })
          .range(from, to)
      ).catch((err) => {
        console.error("Failed fetching shift_logs for QC traceability:", err);
        return [] as DbShiftLogLightRow[];
      }),
    ]);

  // Index inspections by batch_id (and composite fallback)
  const inspectionByBatchId = new Map<string, QcBatchInspection>();
  const inspectionByTuple = new Map<string, QcBatchInspection>();
  for (const row of inspectionRows) {
    const mapped = mapInspectionRow(row);
    if (mapped.batchId) {
      inspectionByBatchId.set(mapped.batchId, mapped);
    }
    const tupleKey = `${mapped.logDate}|${extractShiftCode(mapped.shift)}|${mapped.line
      .trim()
      .toLowerCase()}|${(mapped.itemKey || "").trim().toLowerCase()}`;
    inspectionByTuple.set(tupleKey, mapped);
  }

  // Group defect attributions by inspection_id and batch_id (ordered by groupOrder ASC)
  const sortedAttributions = attributionRows
    .map(mapAttributionRow)
    .sort((a, b) => (a.groupOrder ?? 1) - (b.groupOrder ?? 1));
  const attrsByInspectionId = new Map<string, QcDefectAttribution[]>();
  const attrsByBatchId = new Map<string, QcDefectAttribution[]>();
  for (const mapped of sortedAttributions) {
    if (mapped.inspectionId) {
      const list = attrsByInspectionId.get(mapped.inspectionId) || [];
      list.push(mapped);
      attrsByInspectionId.set(mapped.inspectionId, list);
    }
    if (mapped.batchId) {
      const bList = attrsByBatchId.get(mapped.batchId) || [];
      bList.push(mapped);
      attrsByBatchId.set(mapped.batchId, bList);
    }
  }

  // Index shift_logs by (log_date, shiftCode, line)
  const logsByShiftLine = new Map<string, DbShiftLogLightRow[]>();
  for (const sl of shiftLogRows) {
    const key = `${sl.log_date}|${extractShiftCode(sl.shift)}|${(sl.line || "")
      .trim()
      .toLowerCase()}`;
    const list = logsByShiftLine.get(key) || [];
    list.push(sl);
    logsByShiftLine.set(key, list);
  }

  const batches: QcBatchViewModel[] = prodRows.map((p) => {
    const batchKey = `${p.log_date}|${extractShiftCode(p.shift)}|${(p.line || "")
      .trim()
      .toLowerCase()}|${(p.item_key || "").trim().toLowerCase()}`;
    const inspection =
      inspectionByBatchId.get(p.id) || inspectionByTuple.get(batchKey) || null;
    const attributions = inspection
      ? attrsByInspectionId.get(inspection.id) || attrsByBatchId.get(p.id) || []
      : attrsByBatchId.get(p.id) || [];

    const shiftLineKey = `${p.log_date}|${extractShiftCode(p.shift)}|${(
      p.line || ""
    )
      .trim()
      .toLowerCase()}`;
    const slCandidates = logsByShiftLine.get(shiftLineKey) || [];

    const batchItemKey = (
      p.item_key || buildCanonicalItemKey(p.item_code || "", p.item_name || "")
    )
      .trim()
      .toLowerCase();
    const batchItemNameLower = (p.item_name || "").trim().toLowerCase();
    const batchItemCodeLower = (p.item_code || "").trim().toLowerCase();
    const batchItemId = (p.item_id || "").trim();

    const matchingCandidates: QcCandidateMachineOp[] = [];
    for (const sl of slCandidates) {
      const slItemId = (sl.item_id || "").trim();
      const slItemNameLower = (sl.item_name || "").trim().toLowerCase();
      const slCanonKey = buildCanonicalItemKey("", sl.item_name || "");

      const matchesItem =
        Boolean(batchItemId && slItemId && slItemId === batchItemId) ||
        Boolean(
          batchItemNameLower &&
            slItemNameLower &&
            slItemNameLower === batchItemNameLower
        ) ||
        Boolean(
          batchItemCodeLower &&
            slItemNameLower &&
            slItemNameLower.includes(batchItemCodeLower)
        ) ||
        Boolean(batchItemKey && slCanonKey && slCanonKey === batchItemKey);

      if (!matchesItem) continue;

      matchingCandidates.push({
        shiftLogId: sl.id,
        logDate: sl.log_date,
        shift: sl.shift,
        line: sl.line,
        machineId: sl.machine_id || sl.machine_name || "",
        machineName: sl.machine_name || sl.machine_id || "Unknown Machine",
        operation: (sl.operation || "").trim(),
        operatorName: (sl.operator_name || "").trim(),
        actualOutput: Math.max(0, Number(sl.actual_output) || 0),
      });
    }

    return {
      batchId: p.id,
      logDate: p.log_date,
      shift: p.shift,
      line: p.line,
      itemKey:
        p.item_key || buildCanonicalItemKey(p.item_code || "", p.item_name || ""),
      itemId: p.item_id,
      itemCode: p.item_code || "",
      itemName: p.item_name || "",
      batchQty: Math.max(0, Number(p.total_production) || 0),
      batchRemarks: p.remarks || "",
      inspection,
      attributions,
      candidateRuns: matchingCandidates,
    };
  });

  const shiftOrder = (s: string) => {
    const code = extractShiftCode(s);
    if (code === "shift a") return 1;
    if (code === "shift b") return 2;
    if (code === "shift c") return 3;
    return 9;
  };

  batches.sort((a, b) => {
    const dateCmp = b.logDate.localeCompare(a.logDate);
    if (dateCmp !== 0) return dateCmp;
    const sCmp = shiftOrder(a.shift) - shiftOrder(b.shift);
    if (sCmp !== 0) return sCmp;
    const lCmp = a.line.localeCompare(b.line);
    if (lCmp !== 0) return lCmp;
    return a.itemName.localeCompare(b.itemName);
  });

  return batches;
}

export interface SaveQcBatchInspectionPayload {
  batchId: string;
  logDate: string;
  shift: string;
  line: string;
  itemKey: string;
  itemId?: string | null;
  itemCode: string;
  itemName: string;
  batchQty: number;
  inspectedQty: number;
  passedQty: number;
  reworkQty: number;
  scrapQty: number;
  status: QcBatchStatus;
  inspectorName: string;
  remarks?: string;
  attributions: Array<{
    shiftLogId?: string | null;
    machineId?: string | null;
    machineName: string;
    operation: string;
    operatorName?: string;
    defectType: QcDefectType;
    defectQty: number;
    defectReason?: string;
    isCrossShift?: boolean;
    defectGroupId?: string | null;
    groupOrder?: number;
  }>;
}

export async function saveQcBatchInspection(
  payload: SaveQcBatchInspectionPayload
): Promise<{
  success: boolean;
  inspection: QcBatchInspection;
  attributions: QcDefectAttribution[];
}> {
  const supabase = createAdminClient();

  const batchQty = Math.max(0, Math.round(Number(payload.batchQty) || 0));
  const passedQty = Math.max(0, Math.round(Number(payload.passedQty) || 0));
  const reworkQty = Math.max(0, Math.round(Number(payload.reworkQty) || 0));
  const scrapQty = Math.max(0, Math.round(Number(payload.scrapQty) || 0));
  const inspectedQty = Math.max(0, Math.round(Number(payload.inspectedQty) || 0));

  if (!payload.batchId) {
    throw new Error("Missing batchId for QC inspection.");
  }
  if (passedQty + reworkQty + scrapQty !== inspectedQty) {
    throw new Error(
      `Count mismatch: Passed (${passedQty}) + Rework (${reworkQty}) + Rejected (${scrapQty}) must equal Inspected (${inspectedQty}).`
    );
  }
  if (inspectedQty > batchQty) {
    throw new Error(
      `Inspected quantity (${inspectedQty}) cannot exceed Batch quantity (${batchQty}).`
    );
  }
  if (reworkQty + scrapQty < 0) {
    throw new Error("Defect totals cannot be negative.");
  }

  const status: QcBatchStatus = normalizeStatus(payload.status);
  const cleanInspector = (payload.inspectorName || "").trim();
  const attributions = (payload.attributions || []).map((a, idx) => ({
    shiftLogId: a.shiftLogId || null,
    machineId: a.machineId || null,
    machineName: (a.machineName || "").trim(),
    operation: (a.operation || "").trim(),
    operatorName: (a.operatorName || "").trim(),
    defectType: normalizeDefectType(a.defectType),
    defectQty: Math.max(0, Math.round(Number(a.defectQty) || 0)),
    defectReason: (a.defectReason || "").trim(),
    isCrossShift: Boolean(a.isCrossShift),
    defectGroupId: (a.defectGroupId || "").trim() || null,
    groupOrder: Math.max(1, Math.round(Number(a.groupOrder) || idx + 1)),
  }));

  // Group Rework attributions by defectGroupId (legacy rows without defectGroupId become 1-row sets)
  const reworkSetsMap = new Map<
    string,
    {
      groupOrder: number;
      rows: typeof attributions;
    }
  >();
  attributions.forEach((a, idx) => {
    if (a.defectType !== "rework") return;
    const groupKey = a.defectGroupId || `__legacy_rework_${idx}`;
    const existing = reworkSetsMap.get(groupKey);
    if (existing) {
      existing.rows.push(a);
    } else {
      reworkSetsMap.set(groupKey, {
        groupOrder: a.groupOrder,
        rows: [a],
      });
    }
  });

  // Validate Rework Set consistency & prevent duplicate (Machine, Operation) inside the same set
  let attributedRework = 0;
  let setNumber = 0;
  for (const setGroup of Array.from(reworkSetsMap.values()).sort(
    (a, b) => a.groupOrder - b.groupOrder
  )) {
    setNumber += 1;
    const rowsInSet = setGroup.rows;
    if (rowsInSet.length === 0) continue;

    const firstQty = rowsInSet[0].defectQty;
    const seenMachineOpKeys = new Set<string>();
    for (const row of rowsInSet) {
      if (row.defectQty !== firstQty) {
        throw new Error(
          `Rework Set #${setNumber} has mismatched piece counts across blamed operations.`
        );
      }
      if (row.machineName && row.operation) {
        const machineIdentity = (row.machineId || row.machineName)
          .trim()
          .toLowerCase();
        const opIdentity = row.operation.trim().toLowerCase();
        const pairKey = `${machineIdentity}::${opIdentity}`;
        if (seenMachineOpKeys.has(pairKey)) {
          throw new Error(
            `Rework Set #${setNumber} blames duplicate Machine (${row.machineName}) + Operation (${row.operation}). Remove or pick a different operation/machine.`
          );
        }
        seenMachineOpKeys.add(pairKey);
      }
    }

    if (status === "completed" && firstQty < 1) {
      throw new Error(
        `Rework Set #${setNumber} must have at least 1 piece in the set.`
      );
    }

    attributedRework += firstQty;
  }

  const failedTotal = reworkQty + scrapQty;
  const attributedRejected = attributions
    .filter((a) => a.defectType === "scrap")
    .reduce((sum, a) => sum + a.defectQty, 0);
  const attributedTotal = attributedRework + attributedRejected;

  if (status === "completed") {
    if (!cleanInspector) {
      throw new Error("Inspector Name is required to complete QC inspection.");
    }
    if (inspectedQty !== batchQty) {
      throw new Error(
        `Complete QC requires inspecting the full batch (${inspectedQty} / ${batchQty} pcs).`
      );
    }
    if (attributedRework !== reworkQty) {
      throw new Error(
        `Rework traceability incomplete: allocated ${attributedRework} of ${reworkQty} Rework pcs across Rework Sets.`
      );
    }
    if (attributedRejected !== scrapQty) {
      throw new Error(
        `Rejected traceability incomplete: attributed ${attributedRejected} of ${scrapQty} Rejected pcs.`
      );
    }
    for (const a of attributions) {
      if (a.defectQty < 1) {
        throw new Error("Each defect attribution row must have Qty >= 1.");
      }
      if (!a.machineName || !a.operation) {
        throw new Error(
          "Every defect attribution row must specify both Operation and Machine."
        );
      }
    }
  } else {
    if (attributedRework > reworkQty) {
      throw new Error(
        `Allocated Rework qty (${attributedRework}) cannot exceed Rework qty (${reworkQty}).`
      );
    }
    if (attributedRejected > scrapQty) {
      throw new Error(
        `Attributed Rejected qty (${attributedRejected}) cannot exceed Rejected qty (${scrapQty}).`
      );
    }
    if (attributedTotal > failedTotal) {
      throw new Error(
        `Attributed defect qty (${attributedTotal}) cannot exceed Failed qty (${failedTotal}).`
      );
    }
  }

const qcBatchSaveLocks = new Map<string, Promise<unknown>>();

async function withBatchSaveLock<T>(
  batchId: string,
  fn: () => Promise<T>
): Promise<T> {
  const prev = qcBatchSaveLocks.get(batchId) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tracked = run.finally(() => {
    if (qcBatchSaveLocks.get(batchId) === tracked) {
      qcBatchSaveLocks.delete(batchId);
    }
  });
  qcBatchSaveLocks.set(batchId, tracked);
  return run;
}

  const nowIso = new Date().toISOString();
  const upsertRow = {
    batch_id: payload.batchId,
    log_date: payload.logDate,
    shift: payload.shift,
    line: payload.line,
    item_key: payload.itemKey,
    item_id: payload.itemId || null,
    item_code: payload.itemCode || "",
    item_name: payload.itemName || "",
    batch_qty: batchQty,
    inspected_qty: inspectedQty,
    passed_qty: passedQty,
    rework_qty: reworkQty,
    scrap_qty: scrapQty,
    status,
    inspector_name: cleanInspector,
    remarks: (payload.remarks || "").trim(),
    inspected_at: status === "completed" ? nowIso : null,
    updated_at: nowIso,
  };

  const { savedInspection, savedAttributions } = await withBatchSaveLock(
    payload.batchId,
    async () => {
      const { data: savedInspData, error: inspErr } = await supabase
        .from("qc_batch_inspections")
        .upsert(upsertRow, { onConflict: "batch_id" })
        .select("*")
        .single();

      if (inspErr || !savedInspData) {
        throw new Error(
          inspErr?.message || "Failed to save qc_batch_inspections record."
        );
      }

      const nextInspection = mapInspectionRow(
        savedInspData as DbQcBatchInspectionRow
      );

      // Replace child defect attributions for this inspection_id
      const { error: delErr } = await supabase
        .from("qc_defect_attributions")
        .delete()
        .eq("inspection_id", nextInspection.id);

      if (delErr) {
        throw new Error(
          `Inspection saved, but failed clearing old defect attributions: ${delErr.message}`
        );
      }

      const validAttributions = attributions.filter((a) => a.defectQty > 0);
      let nextAttributions: QcDefectAttribution[] = [];

      if (validAttributions.length > 0) {
        const insertRows = validAttributions.map((a) => ({
          inspection_id: nextInspection.id,
          batch_id: nextInspection.batchId,
          log_date: nextInspection.logDate,
          shift: nextInspection.shift,
          line: nextInspection.line,
          item_key: nextInspection.itemKey,
          item_name: nextInspection.itemName,
          shift_log_id: a.shiftLogId,
          machine_id: a.machineId,
          machine_name: a.machineName,
          operation: a.operation,
          operator_name: a.operatorName,
          defect_type: a.defectType,
          defect_qty: a.defectQty,
          defect_reason: a.defectReason,
          is_cross_shift: a.isCrossShift,
          defect_group_id: a.defectGroupId,
          group_order: a.groupOrder,
        }));

        const { data: attrData, error: attrErr } = await supabase
          .from("qc_defect_attributions")
          .insert(insertRows)
          .select("*");

        if (attrErr) {
          throw new Error(
            `Inspection saved, but failed inserting defect attributions: ${attrErr.message}`
          );
        }

        nextAttributions = ((attrData as DbQcDefectAttributionRow[]) || [])
          .map(mapAttributionRow)
          .sort((a, b) => (a.groupOrder ?? 1) - (b.groupOrder ?? 1));
      }

      return {
        savedInspection: nextInspection,
        savedAttributions: nextAttributions,
      };
    }
  );

  revalidatePath("/quality");

  return {
    success: true,
    inspection: savedInspection,
    attributions: savedAttributions,
  };
}

export async function getAnalyticsQcData(
  fromDate: string,
  toDate: string
): Promise<{
  inspections: QcBatchInspection[];
  attributions: QcDefectAttribution[];
}> {
  if (!fromDate || !toDate) {
    return { inspections: [], attributions: [] };
  }
  const supabase = createAdminClient();

  // Strictly enforce status === 'completed' so draft / in_progress QC never leaks into Analytics
  const inspRows = await fetchPaginated<DbQcBatchInspectionRow>((from, to) =>
    supabase
      .from("qc_batch_inspections")
      .select("*")
      .eq("status", "completed")
      .gte("log_date", fromDate)
      .lte("log_date", toDate)
      .order("id", { ascending: true })
      .range(from, to)
  ).catch((err) => {
    console.warn("getAnalyticsQcData inspections warning:", err);
    return [] as DbQcBatchInspectionRow[];
  });

  const inspections = inspRows
    .map(mapInspectionRow)
    .filter((i) => i.status === "completed");

  if (inspections.length === 0) {
    return { inspections: [], attributions: [] };
  }

  const completedIds = new Set(inspections.map((i) => i.id));
  const attrRows = await fetchPaginated<DbQcDefectAttributionRow>((from, to) =>
    supabase
      .from("qc_defect_attributions")
      .select("*")
      .gte("log_date", fromDate)
      .lte("log_date", toDate)
      .order("group_order", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
  ).catch((err) => {
    console.warn("getAnalyticsQcData attributions warning:", err);
    return [] as DbQcDefectAttributionRow[];
  });

  const attributions = attrRows
    .map(mapAttributionRow)
    .filter((a) => Boolean(a.inspectionId) && completedIds.has(a.inspectionId))
    .sort((a, b) => (a.groupOrder ?? 1) - (b.groupOrder ?? 1));

  return {
    inspections,
    attributions,
  };
}

export async function getQualityPageBundle(
  fromDate: string,
  toDate: string
): Promise<{
  batches: QcBatchViewModel[];
  inspectors: QcInspector[];
  defectReasons: QcDefectReason[];
}> {
  const [batches, refLists] = await Promise.all([
    getQualityBatchesForRange(fromDate, toDate),
    getQcReferenceLists(),
  ]);
  return {
    batches,
    inspectors: refLists.inspectors,
    defectReasons: refLists.defectReasons,
  };
}
