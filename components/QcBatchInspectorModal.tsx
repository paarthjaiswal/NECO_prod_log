"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Plus,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import {
  MasterDataState,
  QcBatchInspection,
  QcBatchStatus,
  QcBatchViewModel,
  QcCandidateMachineOp,
  QcDefectAttribution,
  QcDefectReason,
  QcInspector,
} from "@/types";
import { OEE_METRIC_COLORS } from "@/lib/metricColors";
import { formatDisplayDate } from "@/lib/dateFormat";
import { parseOperationsList } from "@/lib/itemOperations";
import { Spinner } from "@/components/LoadingIndicators";
import { useFeedback } from "@/context/FeedbackContext";
import {
  addQcDefectReason,
  addQcInspector,
  saveQcBatchInspection,
} from "@/actions/qualityActions";

const INSPECTOR_STORAGE_KEY = "qc_last_inspector_name";
const PWA_QC_INSPECTOR_STORAGE_KEY = "neco_qc_last_inspector";

interface BlameFields {
  localId: string;
  operation: string;
  machineId: string;
  machineName: string;
  operatorName: string;
  shiftLogId: string | null;
  defectReason: string;
  isCrossShift: boolean;
}

interface ReworkSetDraft {
  localId: string;
  groupId: string;
  qty: number;
  blames: BlameFields[];
}

interface RejectedRowDraft extends BlameFields {
  defectQty: number;
}

interface QcBatchInspectorModalProps {
  batch: QcBatchViewModel;
  masterData: MasterDataState;
  inspectors: QcInspector[];
  defectReasons: QcDefectReason[];
  onInspectorAdded: (inspector: QcInspector) => void;
  onDefectReasonAdded: (reason: QcDefectReason) => void;
  onClose: () => void;
  onSaved: (
    batchId: string,
    inspection: QcBatchInspection,
    attributions: QcDefectAttribution[]
  ) => void;
}

function makeLocalId(): string {
  return `def_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function makeGroupUuid(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getQualityBadgeClass(pct: number | null): string {
  if (pct === null) {
    return "bg-slate-100 text-slate-600 border-slate-200";
  }
  if (pct >= 98) return "bg-teal-100 text-teal-800 border-teal-300";
  if (pct >= 95) return "bg-emerald-100 text-emerald-800 border-emerald-300";
  if (pct >= 90) return "bg-amber-100 text-amber-800 border-amber-300";
  return "bg-rose-100 text-rose-800 border-rose-300";
}

export const QcBatchInspectorModal: React.FC<QcBatchInspectorModalProps> = ({
  batch,
  masterData,
  inspectors,
  defectReasons,
  onInspectorAdded,
  onDefectReasonAdded,
  onClose,
  onSaved,
}) => {
  const { runWithFeedback, notifyError, notifySuccess } = useFeedback();

  const [inspectorName, setInspectorName] = useState<string>(() => {
    if (batch.inspection?.inspectorName) return batch.inspection.inspectorName;
    if (typeof window !== "undefined") {
      try {
        return (
          localStorage.getItem(PWA_QC_INSPECTOR_STORAGE_KEY) ||
          localStorage.getItem(INSPECTOR_STORAGE_KEY) ||
          ""
        );
      } catch {
        return "";
      }
    }
    return "";
  });

  // Inline + Add QC Inspector state
  const [showAddInspector, setShowAddInspector] = useState<boolean>(false);
  const [newInspectorInput, setNewInspectorInput] = useState<string>("");
  const [isAddingInspector, setIsAddingInspector] = useState<boolean>(false);

  // Inline + Add Defect Reason state (rowLocalId tracks which row clicked +)
  const [addingReasonForRowId, setAddingReasonForRowId] = useState<string | null>(
    null
  );
  const [newReasonInput, setNewReasonInput] = useState<string>("");
  const [isAddingReason, setIsAddingReason] = useState<boolean>(false);

  const [passedQty, setPassedQty] = useState<number>(() =>
    batch.inspection ? batch.inspection.passedQty : batch.batchQty
  );
  const [reworkQty, setReworkQty] = useState<number>(() =>
    batch.inspection ? batch.inspection.reworkQty : 0
  );
  const [scrapQty, setScrapQty] = useState<number>(() =>
    batch.inspection ? batch.inspection.scrapQty : 0
  );
  const [remarks, setRemarks] = useState<string>(
    () => batch.inspection?.remarks || ""
  );
  const [reworkSets, setReworkSets] = useState<ReworkSetDraft[]>(() => {
    const reworkAttrs = (batch.attributions || [])
      .filter((a) => a.defectType === "rework")
      .sort((a, b) => (a.groupOrder ?? 1) - (b.groupOrder ?? 1));
    const grouped = new Map<string, QcDefectAttribution[]>();
    for (const a of reworkAttrs) {
      const key = a.defectGroupId || a.id || makeLocalId();
      const list = grouped.get(key) || [];
      list.push(a);
      grouped.set(key, list);
    }
    return Array.from(grouped.values()).map((rows) => ({
      localId: makeLocalId(),
      groupId: rows[0]?.defectGroupId || makeGroupUuid(),
      qty: Math.max(1, Math.round(Number(rows[0]?.defectQty) || 1)),
      blames: rows.map((a) => ({
        localId: a.id || makeLocalId(),
        operation: a.operation,
        machineId: a.machineId || "",
        machineName: a.machineName,
        operatorName: a.operatorName || "",
        shiftLogId: a.shiftLogId || null,
        defectReason: a.defectReason || "",
        isCrossShift: Boolean(a.isCrossShift),
      })),
    }));
  });

  const [rejectedRows, setRejectedRows] = useState<RejectedRowDraft[]>(() =>
    (batch.attributions || [])
      .filter((a) => a.defectType === "scrap")
      .map((a) => ({
        localId: a.id || makeLocalId(),
        defectQty: Math.max(1, Math.round(Number(a.defectQty) || 1)),
        operation: a.operation,
        machineId: a.machineId || "",
        machineName: a.machineName,
        operatorName: a.operatorName || "",
        shiftLogId: a.shiftLogId || null,
        defectReason: a.defectReason || "",
        isCrossShift: Boolean(a.isCrossShift),
      }))
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  useEffect(() => {
    if (inspectorName.trim() && typeof window !== "undefined") {
      try {
        const clean = inspectorName.trim();
        localStorage.setItem(INSPECTOR_STORAGE_KEY, clean);
        localStorage.setItem(PWA_QC_INSPECTOR_STORAGE_KEY, clean);
      } catch {
        // ignore
      }
    }
  }, [inspectorName]);

  // Preserve legacy inspector name in dropdown if not in master list
  const inspectorOptions = useMemo(() => {
    const names = inspectors.map((i) => i.name).filter(Boolean);
    const saved = inspectorName.trim();
    if (
      saved &&
      !names.some((n) => n.toLowerCase() === saved.toLowerCase())
    ) {
      return [saved, ...names];
    }
    return names;
  }, [inspectors, inspectorName]);

  // Operations run on this (Date, Shift, Line, Item) grouped first
  const shiftOperations = useMemo(() => {
    const seen = new Map<string, string>();
    for (const run of batch.candidateRuns) {
      const op = (run.operation || "").trim();
      if (!op) continue;
      const key = op.toLowerCase();
      if (!seen.has(key)) seen.set(key, op);
    }
    return Array.from(seen.values());
  }, [batch.candidateRuns]);

  // Master item operations (for cross-shift carryover)
  const otherItemOperations = useMemo(() => {
    const shiftSet = new Set(shiftOperations.map((o) => o.toLowerCase()));
    const result = new Map<string, string>();
    const itemNameLower = (batch.itemName || "").trim().toLowerCase();
    const itemCodeLower = (batch.itemCode || "").trim().toLowerCase();

    for (const item of masterData.items || []) {
      const matches =
        (batch.itemId && item.id === batch.itemId) ||
        (itemNameLower &&
          (item.itemName || "").trim().toLowerCase() === itemNameLower) ||
        (itemCodeLower &&
          (item.itemCode || "").trim().toLowerCase() === itemCodeLower);
      if (!matches) continue;
      for (const op of parseOperationsList(item.operation)) {
        const key = op.toLowerCase();
        if (!shiftSet.has(key) && !result.has(key)) {
          result.set(key, op);
        }
      }
    }

    for (const ct of masterData.cycleTimes || []) {
      if (batch.itemId && ct.itemId !== batch.itemId) continue;
      for (const op of parseOperationsList(ct.operation)) {
        const key = op.toLowerCase();
        if (!shiftSet.has(key) && !result.has(key)) {
          result.set(key, op);
        }
      }
    }

    return Array.from(result.values()).sort();
  }, [
    batch.itemId,
    batch.itemName,
    batch.itemCode,
    masterData.items,
    masterData.cycleTimes,
    shiftOperations,
  ]);

  const activeMachines = useMemo(() => {
    return (masterData.machines || [])
      .filter((m) => (m.status || "").trim().toLowerCase() !== "disabled")
      .sort((a, b) => {
        const lineA = (a.line || "").localeCompare(b.line || "");
        if (lineA !== 0) return lineA;
        return (a.name || "").localeCompare(b.name || "");
      });
  }, [masterData.machines]);

  const getCandidatesForOp = (op: string): QcCandidateMachineOp[] => {
    const clean = op.trim().toLowerCase();
    if (!clean) return [];
    return batch.candidateRuns.filter(
      (c) => c.operation.trim().toLowerCase() === clean
    );
  };

  const makeBlankBlame = (preferredOp?: string): BlameFields => {
    const defaultOp =
      preferredOp || shiftOperations[0] || otherItemOperations[0] || "";
    const opCandidates = defaultOp
      ? batch.candidateRuns.filter(
          (c) => c.operation.trim().toLowerCase() === defaultOp.toLowerCase()
        )
      : [];

    let machineId = "";
    let machineName = "";
    let operatorName = "";
    let shiftLogId: string | null = null;
    let isCrossShift = false;

    if (opCandidates.length === 1) {
      machineId = opCandidates[0].machineId;
      machineName = opCandidates[0].machineName;
      operatorName = opCandidates[0].operatorName;
      shiftLogId = opCandidates[0].shiftLogId;
    } else if (defaultOp && opCandidates.length === 0) {
      isCrossShift = true;
    }

    return {
      localId: makeLocalId(),
      operation: defaultOp,
      machineId,
      machineName,
      operatorName,
      shiftLogId,
      defectReason: "",
      isCrossShift,
    };
  };

  const makeBlankReworkSet = (qty: number): ReworkSetDraft => ({
    localId: makeLocalId(),
    groupId: makeGroupUuid(),
    qty: Math.max(1, qty),
    blames: [makeBlankBlame()],
  });

  const makeBlankRejectedRow = (qty: number): RejectedRowDraft => ({
    ...makeBlankBlame(),
    defectQty: Math.max(1, qty),
  });

  const attributedRework = useMemo(
    () =>
      reworkSets.reduce(
        (sum, s) => sum + Math.max(0, Number(s.qty) || 0),
        0
      ),
    [reworkSets]
  );
  const attributedRejected = useMemo(
    () =>
      rejectedRows.reduce(
        (sum, r) => sum + Math.max(0, Number(r.defectQty) || 0),
        0
      ),
    [rejectedRows]
  );

  const inspectedQty = passedQty + reworkQty + scrapQty;
  const remainingRework = reworkQty - attributedRework;
  const remainingRejected = scrapQty - attributedRejected;
  const liveQualityPct =
    inspectedQty > 0
      ? Number(((passedQty / inspectedQty) * 100).toFixed(1))
      : null;

  // Auto-seed 1 Rework Set when Rework rises > 0 and Section B has none
  useEffect(() => {
    if (reworkQty > 0 && reworkSets.length === 0) {
      setReworkSets([makeBlankReworkSet(reworkQty)]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reworkQty]);

  // Auto-seed 1 trace row when Rejected rises > 0 and Section C has none
  useEffect(() => {
    if (scrapQty > 0 && rejectedRows.length === 0) {
      setRejectedRows([makeBlankRejectedRow(scrapQty)]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrapQty]);

  const handleAllPassed = () => {
    setPassedQty(batch.batchQty);
    setReworkQty(0);
    setScrapQty(0);
    setReworkSets([]);
    setRejectedRows([]);
    setFormError(null);
  };

  const handleAddInspectorInline = async () => {
    const clean = newInspectorInput.trim();
    if (!clean) return;
    setIsAddingInspector(true);
    try {
      const created = await addQcInspector(clean);
      onInspectorAdded(created);
      setInspectorName(created.name);
      setNewInspectorInput("");
      setShowAddInspector(false);
      notifySuccess("QC Inspector Added", `Selected "${created.name}"`);
    } catch (err) {
      notifyError(
        "Failed to Add Inspector",
        err instanceof Error ? err.message : "Could not save QC inspector."
      );
    } finally {
      setIsAddingInspector(false);
    }
  };

  const handleAddDefectReasonInline = async (targetRowId: string) => {
    const clean = newReasonInput.trim();
    if (!clean) return;
    setIsAddingReason(true);
    try {
      const created = await addQcDefectReason(clean);
      onDefectReasonAdded(created);
      setReworkSets((prev) =>
        prev.map((s) => ({
          ...s,
          blames: s.blames.map((b) =>
            b.localId === targetRowId ? { ...b, defectReason: created.name } : b
          ),
        }))
      );
      setRejectedRows((prev) =>
        prev.map((r) =>
          r.localId === targetRowId ? { ...r, defectReason: created.name } : r
        )
      );
      setNewReasonInput("");
      setAddingReasonForRowId(null);
      notifySuccess("Defect Reason Added", `Added "${created.name}"`);
    } catch (err) {
      notifyError(
        "Failed to Add Defect Reason",
        err instanceof Error ? err.message : "Could not save defect reason."
      );
    } finally {
      setIsAddingReason(false);
    }
  };

  const applyOperationChange = <T extends BlameFields>(
    row: T,
    nextOp: string
  ): T => {
    const opCandidates = getCandidatesForOp(nextOp);
    if (opCandidates.length === 1) {
      const only = opCandidates[0];
      return {
        ...row,
        operation: nextOp,
        machineId: only.machineId,
        machineName: only.machineName,
        operatorName: only.operatorName,
        shiftLogId: only.shiftLogId,
        isCrossShift: false,
      };
    }
    return {
      ...row,
      operation: nextOp,
      machineId: "",
      machineName: "",
      operatorName: "",
      shiftLogId: null,
      isCrossShift: nextOp.trim().length > 0 && opCandidates.length === 0,
    };
  };

  const applyMachineSelect = <T extends BlameFields>(
    row: T,
    encodedVal: string
  ): T => {
    if (!encodedVal) {
      return {
        ...row,
        machineId: "",
        machineName: "",
        operatorName: "",
        shiftLogId: null,
      };
    }
    if (encodedVal.startsWith("run:")) {
      const slId = encodedVal.slice(4);
      const matched = batch.candidateRuns.find((c) => c.shiftLogId === slId);
      if (matched) {
        return {
          ...row,
          machineId: matched.machineId,
          machineName: matched.machineName,
          operatorName: matched.operatorName,
          shiftLogId: matched.shiftLogId,
          isCrossShift: false,
        };
      }
    }
    if (encodedVal.startsWith("master:")) {
      const mId = encodedVal.slice(7);
      const m = activeMachines.find((x) => x.id === mId);
      if (m) {
        return {
          ...row,
          machineId: m.id,
          machineName: m.name,
          operatorName: "",
          shiftLogId: null,
          isCrossShift: true,
        };
      }
    }
    return row;
  };

  const handleAddReworkSet = () => {
    setReworkSets((prev) => [
      ...prev,
      makeBlankReworkSet(Math.max(1, remainingRework)),
    ]);
  };

  const handleAddBlameToSet = (setLocalId: string) => {
    setReworkSets((prev) =>
      prev.map((s) => {
        if (s.localId !== setLocalId) return s;
        const usedOps = new Set(
          s.blames.map((b) => b.operation.trim().toLowerCase()).filter(Boolean)
        );
        const nextUnusedOp = shiftOperations.find(
          (op) => !usedOps.has(op.toLowerCase())
        );
        return {
          ...s,
          blames: [...s.blames, makeBlankBlame(nextUnusedOp)],
        };
      })
    );
  };

  const handleAddRejectedRow = () => {
    setRejectedRows((prev) => [
      ...prev,
      makeBlankRejectedRow(Math.max(1, remainingRejected)),
    ]);
  };

  const handleSave = async (targetStatus: QcBatchStatus) => {
    setFormError(null);

    if (passedQty < 0 || reworkQty < 0 || scrapQty < 0) {
      setFormError(
        "Passed, Rework, and Rejected counts cannot be negative."
      );
      return;
    }
    if (inspectedQty > batch.batchQty) {
      setFormError(
        `Inspected total (${inspectedQty} pcs) exceeds Batch Qty (${batch.batchQty} pcs).`
      );
      return;
    }

    const activeReworkSets =
      reworkQty > 0
        ? reworkSets.filter((s) => (Number(s.qty) || 0) > 0)
        : [];
    const activeRejectedRows =
      scrapQty > 0
        ? rejectedRows.filter((d) => (Number(d.defectQty) || 0) > 0)
        : [];

    if (attributedRework > reworkQty) {
      setFormError(
        `Section B allocated Rework (${attributedRework} pcs) exceeds Rework Qty (${reworkQty} pcs).`
      );
      return;
    }
    if (attributedRejected > scrapQty) {
      setFormError(
        `Section C attributed Rejected (${attributedRejected} pcs) exceeds Rejected Qty (${scrapQty} pcs).`
      );
      return;
    }

    // Check duplicate (Machine, Operation) inside the same Rework Set
    for (let sIdx = 0; sIdx < activeReworkSets.length; sIdx++) {
      const setItem = activeReworkSets[sIdx];
      const seenPairs = new Set<string>();
      for (const blame of setItem.blames) {
        if (blame.machineName.trim() && blame.operation.trim()) {
          const machineKey = (blame.machineId || blame.machineName)
            .trim()
            .toLowerCase();
          const opKey = blame.operation.trim().toLowerCase();
          const pairKey = `${machineKey}::${opKey}`;
          if (seenPairs.has(pairKey)) {
            setFormError(
              `Rework Set #${sIdx + 1} blames duplicate Machine (${blame.machineName}) + Operation (${blame.operation}). Pick a different operation/machine or remove the duplicate.`
            );
            return;
          }
          seenPairs.add(pairKey);
        }
      }
    }

    if (targetStatus === "completed") {
      if (!inspectorName.trim()) {
        setFormError("Please select or add a QC Inspector before completing.");
        return;
      }
      if (inspectedQty !== batch.batchQty) {
        setFormError(
          `Complete QC requires all ${batch.batchQty} pcs accounted for (currently ${inspectedQty} / ${batch.batchQty} pcs). Use Save Draft if partial.`
        );
        return;
      }
      if (attributedRework !== reworkQty) {
        setFormError(
          `Section B (Rework Sets) traceability incomplete: allocated ${attributedRework} of ${reworkQty} Rework pcs.`
        );
        return;
      }
      if (attributedRejected !== scrapQty) {
        setFormError(
          `Section C (Rejected) traceability incomplete: attributed ${attributedRejected} of ${scrapQty} Rejected pcs.`
        );
        return;
      }
      for (let sIdx = 0; sIdx < activeReworkSets.length; sIdx++) {
        const setItem = activeReworkSets[sIdx];
        if (setItem.blames.length === 0) {
          setFormError(
            `Rework Set #${sIdx + 1} needs at least one blamed Operation & Machine.`
          );
          return;
        }
        for (const blame of setItem.blames) {
          if (!blame.operation.trim() || !blame.machineName.trim()) {
            setFormError(
              `Rework Set #${sIdx + 1} has a row missing an Operation or Machine.`
            );
            return;
          }
        }
      }
      for (const d of activeRejectedRows) {
        if (!d.operation.trim() || !d.machineName.trim()) {
          setFormError(
            "Section C (Rejected) trace row is missing an Operation or Machine."
          );
          return;
        }
      }
    }

    const serializedAttributions = [
      ...activeReworkSets.flatMap((setItem, sIdx) =>
        setItem.blames.map((b) => ({
          shiftLogId: b.shiftLogId,
          machineId: b.machineId || null,
          machineName: b.machineName,
          operation: b.operation,
          operatorName: b.operatorName,
          defectType: "rework" as const,
          defectQty: Number(setItem.qty) || 0,
          defectReason: b.defectReason,
          isCrossShift: b.isCrossShift,
          defectGroupId: setItem.groupId,
          groupOrder: sIdx + 1,
        }))
      ),
      ...activeRejectedRows.map((d, rIdx) => ({
        shiftLogId: d.shiftLogId,
        machineId: d.machineId || null,
        machineName: d.machineName,
        operation: d.operation,
        operatorName: d.operatorName,
        defectType: "scrap" as const,
        defectQty: Number(d.defectQty) || 0,
        defectReason: d.defectReason,
        isCrossShift: d.isCrossShift,
        defectGroupId: makeGroupUuid(),
        groupOrder: activeReworkSets.length + rIdx + 1,
      })),
    ];

    setIsSaving(true);
    try {
      const res = await runWithFeedback(
        () =>
          saveQcBatchInspection({
            batchId: batch.batchId,
            logDate: batch.logDate,
            shift: batch.shift,
            line: batch.line,
            itemKey: batch.itemKey,
            itemId: batch.itemId,
            itemCode: batch.itemCode,
            itemName: batch.itemName,
            batchQty: batch.batchQty,
            inspectedQty,
            passedQty,
            reworkQty,
            scrapQty,
            status: targetStatus,
            inspectorName: inspectorName.trim(),
            remarks: remarks.trim(),
            attributions: serializedAttributions,
          }),
        {
          loadingMessage:
            targetStatus === "completed"
              ? "Completing QC Inspection..."
              : "Saving QC Draft...",
          successTitle:
            targetStatus === "completed"
              ? "QC Inspection Completed"
              : "QC Draft Saved",
          successDetail: `${batch.itemName}: ${passedQty}/${inspectedQty} passed${
            reworkQty + scrapQty > 0
              ? ` · ${reworkQty} Rework, ${scrapQty} Rejected`
              : ""
          }`,
          errorTitle: "Could Not Save QC Inspection",
        }
      );

      if (res?.success) {
        if (typeof window !== "undefined") {
          try {
            localStorage.setItem("neco_qc_last_updated_at", String(Date.now()));
          } catch {
            // ignore storage errors
          }
        }
        onSaved(batch.batchId, res.inspection, res.attributions);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const reasonNames = useMemo(
    () => defectReasons.map((r) => r.name).filter(Boolean),
    [defectReasons]
  );

  const renderBlameSelectors = (
    row: BlameFields,
    handlers: {
      onOperationChange: (nextOp: string) => void;
      onMachineSelect: (encodedVal: string) => void;
      onReasonChange: (nextReason: string) => void;
      onCrossShiftChange: (checked: boolean) => void;
    },
    qtySlot?: React.ReactNode
  ) => {
    const opCandidates = row.operation
      ? getCandidatesForOp(row.operation)
      : [];
    const machineValue = row.shiftLogId
      ? `run:${row.shiftLogId}`
      : row.machineId
        ? `master:${row.machineId}`
        : "";
    const curReason = row.defectReason.trim();
    const rowReasonOptions =
      curReason &&
      !reasonNames.some((n) => n.toLowerCase() === curReason.toLowerCase())
        ? [curReason, ...reasonNames]
        : reasonNames;
    const isAddingForThisRow = addingReasonForRowId === row.localId;

    return (
      <div className="space-y-2 min-w-0">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          {qtySlot}

          {/* Operation */}
          <div className={`${qtySlot ? "sm:col-span-5" : "sm:col-span-6"} min-w-0`}>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
              Operation
            </label>
            <select
              value={row.operation}
              onChange={(e) => handlers.onOperationChange(e.target.value)}
              className="w-full min-w-0 max-w-full truncate min-h-[44px] md:min-h-0 px-2.5 py-2 md:px-2 md:py-1.5 text-base md:text-xs font-semibold bg-white border border-slate-300 rounded-lg md:rounded text-slate-900"
            >
              <option value="">-- Select Operation --</option>
              {shiftOperations.length > 0 && (
                <optgroup label="Logged on This Shift & Line">
                  {shiftOperations.map((op) => (
                    <option key={`sh_${op}`} value={op}>
                      {op}
                    </option>
                  ))}
                </optgroup>
              )}
              {otherItemOperations.length > 0 && (
                <optgroup label="Other Item Operations (Earlier Shift / Carryover)">
                  {otherItemOperations.map((op) => (
                    <option key={`ot_${op}`} value={op}>
                      {op}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>

          {/* Machine */}
          <div className={`${qtySlot ? "sm:col-span-5" : "sm:col-span-6"} min-w-0`}>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
              Machine{" "}
              {opCandidates.length === 1 && row.machineName && (
                <span className="text-teal-700 font-bold normal-case">
                  (Auto-matched)
                </span>
              )}
            </label>
            <select
              value={machineValue}
              onChange={(e) => handlers.onMachineSelect(e.target.value)}
              className="w-full min-w-0 max-w-full truncate min-h-[44px] md:min-h-0 px-2.5 py-2 md:px-2 md:py-1.5 text-base md:text-xs font-semibold bg-white border border-slate-300 rounded-lg md:rounded text-slate-900"
            >
              <option value="">-- Select Machine --</option>
              {opCandidates.length > 0 && (
                <optgroup label="Ran This Operation (This Shift & Line)">
                  {opCandidates.map((c) => (
                    <option key={c.shiftLogId} value={`run:${c.shiftLogId}`}>
                      {c.machineName}
                      {c.operatorName ? ` · ${c.operatorName}` : ""} (
                      {c.actualOutput} pcs)
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="All Active Machines (Cross-Shift / Line Override)">
                {activeMachines.map((m) => (
                  <option key={m.id} value={`master:${m.id}`}>
                    {m.name} ({m.line || "Plant"})
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
        </div>

        {/* Defect Reason Dropdown + Inline Add + Operator / Cross-Shift */}
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
          <div className="sm:col-span-6 min-w-0">
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
              Defect Reason Category
            </label>
            {isAddingForThisRow ? (
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 min-w-0">
                <input
                  type="text"
                  inputMode="text"
                  value={newReasonInput}
                  onChange={(e) => setNewReasonInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddDefectReasonInline(row.localId);
                    }
                  }}
                  placeholder="New defect reason..."
                  className="flex-1 min-w-[140px] min-h-[44px] md:min-h-0 px-2.5 py-2 md:px-2 md:py-1 text-base md:text-xs bg-white border border-teal-400 rounded-lg md:rounded text-slate-900 focus:outline-none focus:border-teal-600"
                  autoFocus
                />
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={isAddingReason || !newReasonInput.trim()}
                    onClick={() => handleAddDefectReasonInline(row.localId)}
                    className="min-h-[44px] md:min-h-0 px-3 py-2 md:px-2.5 md:py-1 rounded-lg md:rounded bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                  >
                    {isAddingReason ? "Saving..." : "Save"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddingReasonForRowId(null);
                      setNewReasonInput("");
                    }}
                    className="min-h-[44px] md:min-h-0 px-2.5 py-2 md:px-2 md:py-1 rounded-lg md:rounded border border-slate-300 bg-white text-slate-600 text-xs font-semibold hover:bg-slate-100 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 min-w-0">
                <select
                  value={row.defectReason}
                  onChange={(e) => handlers.onReasonChange(e.target.value)}
                  className="flex-1 min-w-0 w-0 max-w-full truncate min-h-[44px] md:min-h-0 px-2.5 py-2 md:px-2 md:py-1.5 text-base md:text-xs bg-white border border-slate-300 rounded-lg md:rounded text-slate-900 font-medium"
                >
                  <option value="">-- Defect Reason (Optional) --</option>
                  {rowReasonOptions.map((reason) => (
                    <option key={reason} value={reason}>
                      {reason}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setAddingReasonForRowId(row.localId);
                    setNewReasonInput("");
                  }}
                  title="Add new defect reason category"
                  className="min-h-[44px] md:min-h-0 px-3 py-2 md:px-2 md:py-1.5 rounded-lg md:rounded bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold flex items-center gap-0.5 shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add</span>
                </button>
              </div>
            )}
          </div>

          <div className="sm:col-span-3 text-[11px] text-slate-500 truncate pb-1">
            {row.operatorName ? (
              <span>
                Op:{" "}
                <strong className="text-slate-700">{row.operatorName}</strong>
              </span>
            ) : (
              <span>Op: Unassigned</span>
            )}
          </div>

          <div className="sm:col-span-3 pb-1 flex sm:justify-end">
            <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={row.isCrossShift}
                onChange={(e) => handlers.onCrossShiftChange(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Cross-Shift</span>
            </label>
          </div>
        </div>
      </div>
    );
  };

  const renderReworkSets = () => {
    return (
      <div className="space-y-3">
        {reworkSets.map((setItem, setIdx) => {
          const pairCounts = new Map<string, number>();
          for (const b of setItem.blames) {
            if (!b.machineName.trim() || !b.operation.trim()) continue;
            const k = `${(b.machineId || b.machineName)
              .trim()
              .toLowerCase()}::${b.operation.trim().toLowerCase()}`;
            pairCounts.set(k, (pairCounts.get(k) || 0) + 1);
          }
          const hasDuplicates = Array.from(pairCounts.values()).some(
            (count) => count > 1
          );

          return (
            <div
              key={setItem.localId}
              className="p-3 rounded-lg border border-amber-300 bg-amber-50/35 space-y-2.5"
            >
              {/* Rework Set Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-amber-200/80">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2 py-0.5 rounded text-[11px] font-extrabold uppercase border bg-amber-100 text-amber-900 border-amber-300">
                    Rework Set #{setIdx + 1}
                  </span>
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-white text-amber-800 border border-amber-200">
                    {setItem.blames.length}{" "}
                    {setItem.blames.length === 1 ? "Op Blamed" : "Ops Blamed"}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label className="text-[11px] font-bold text-amber-950">
                    Items in Set:
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      min={1}
                      value={setItem.qty}
                      onChange={(e) => {
                        const nextQty = Math.max(
                          1,
                          Math.round(Number(e.target.value) || 0)
                        );
                        setReworkSets((prev) =>
                          prev.map((s) =>
                            s.localId === setItem.localId
                              ? { ...s, qty: nextQty }
                              : s
                          )
                        );
                      }}
                      className="w-20 md:w-16 min-h-[44px] md:min-h-0 px-2 py-1.5 md:py-1 text-base md:text-xs font-mono font-bold bg-white border border-amber-300 rounded-lg md:rounded text-slate-900 text-center"
                    />
                    <span className="text-[11px] font-semibold text-slate-600">
                      pcs
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setReworkSets((prev) =>
                        prev.filter((s) => s.localId !== setItem.localId)
                      )
                    }
                    className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                    title={`Remove Rework Set #${setIdx + 1}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {hasDuplicates && (
                <div className="rounded border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-800 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                  <span>
                    Duplicate Machine + Operation detected in Set #
                    {setIdx + 1}. Choose a distinct operation/machine or remove
                    the extra row.
                  </span>
                </div>
              )}

              {/* Blamed Operations / Machines in this Set */}
              <div className="space-y-2">
                {setItem.blames.map((blame, blameIdx) => {
                  const pairKey =
                    blame.machineName.trim() && blame.operation.trim()
                      ? `${(blame.machineId || blame.machineName)
                          .trim()
                          .toLowerCase()}::${blame.operation
                          .trim()
                          .toLowerCase()}`
                      : "";
                  const isDupRow =
                    Boolean(pairKey) && (pairCounts.get(pairKey) || 0) > 1;

                  return (
                    <div
                      key={blame.localId}
                      className={`p-2 rounded-md border bg-white ${
                        isDupRow ? "border-rose-300" : "border-amber-200/80"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                          Blamed Operation #{blameIdx + 1} (for {setItem.qty}{" "}
                          pcs)
                        </span>
                        {setItem.blames.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setReworkSets((prev) =>
                                prev.map((s) =>
                                  s.localId === setItem.localId
                                    ? {
                                        ...s,
                                        blames: s.blames.filter(
                                          (b) => b.localId !== blame.localId
                                        ),
                                      }
                                    : s
                                )
                              )
                            }
                            className="p-0.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                            title="Remove blamed operation from set"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {renderBlameSelectors(blame, {
                        onOperationChange: (nextOp) =>
                          setReworkSets((prev) =>
                            prev.map((s) =>
                              s.localId === setItem.localId
                                ? {
                                    ...s,
                                    blames: s.blames.map((b) =>
                                      b.localId === blame.localId
                                        ? applyOperationChange(b, nextOp)
                                        : b
                                    ),
                                  }
                                : s
                            )
                          ),
                        onMachineSelect: (encodedVal) =>
                          setReworkSets((prev) =>
                            prev.map((s) =>
                              s.localId === setItem.localId
                                ? {
                                    ...s,
                                    blames: s.blames.map((b) =>
                                      b.localId === blame.localId
                                        ? applyMachineSelect(b, encodedVal)
                                        : b
                                    ),
                                  }
                                : s
                            )
                          ),
                        onReasonChange: (nextReason) =>
                          setReworkSets((prev) =>
                            prev.map((s) =>
                              s.localId === setItem.localId
                                ? {
                                    ...s,
                                    blames: s.blames.map((b) =>
                                      b.localId === blame.localId
                                        ? { ...b, defectReason: nextReason }
                                        : b
                                    ),
                                  }
                                : s
                            )
                          ),
                        onCrossShiftChange: (checked) =>
                          setReworkSets((prev) =>
                            prev.map((s) =>
                              s.localId === setItem.localId
                                ? {
                                    ...s,
                                    blames: s.blames.map((b) =>
                                      b.localId === blame.localId
                                        ? { ...b, isCrossShift: checked }
                                        : b
                                    ),
                                  }
                                : s
                            )
                          ),
                      })}
                    </div>
                  );
                })}
              </div>

              <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() => handleAddBlameToSet(setItem.localId)}
                  className="w-full sm:w-auto min-h-[42px] md:min-h-0 px-3 py-2 md:px-2.5 md:py-1 rounded-lg md:rounded border border-amber-300 bg-white hover:bg-amber-100/70 text-amber-900 text-xs md:text-[11px] font-bold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>
                    Add Another Operation / Machine to Set #{setIdx + 1}
                  </span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderRejectedRows = () => {
    return (
      <div className="space-y-2.5">
        {rejectedRows.map((row, idx) => (
          <div
            key={row.localId}
            className="p-2.5 rounded-lg border border-rose-200 bg-slate-50/70 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase border bg-rose-100 text-rose-900 border-rose-300">
                Rejected #{idx + 1}
              </span>
              <button
                type="button"
                onClick={() =>
                  setRejectedRows((prev) =>
                    prev.filter((r) => r.localId !== row.localId)
                  )
                }
                className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                title="Remove trace row"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {renderBlameSelectors(
              row,
              {
                onOperationChange: (nextOp) =>
                  setRejectedRows((prev) =>
                    prev.map((r) =>
                      r.localId === row.localId
                        ? applyOperationChange(r, nextOp)
                        : r
                    )
                  ),
                onMachineSelect: (encodedVal) =>
                  setRejectedRows((prev) =>
                    prev.map((r) =>
                      r.localId === row.localId
                        ? applyMachineSelect(r, encodedVal)
                        : r
                    )
                  ),
                onReasonChange: (nextReason) =>
                  setRejectedRows((prev) =>
                    prev.map((r) =>
                      r.localId === row.localId
                        ? { ...r, defectReason: nextReason }
                        : r
                    )
                  ),
                onCrossShiftChange: (checked) =>
                  setRejectedRows((prev) =>
                    prev.map((r) =>
                      r.localId === row.localId
                        ? { ...r, isCrossShift: checked }
                        : r
                    )
                  ),
              },
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                  Qty (pcs)
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  min={1}
                  value={row.defectQty}
                  onChange={(e) =>
                    setRejectedRows((prev) =>
                      prev.map((r) =>
                        r.localId === row.localId
                          ? {
                              ...r,
                              defectQty: Math.max(
                                1,
                                Math.round(Number(e.target.value) || 0)
                              ),
                            }
                          : r
                      )
                    )
                  }
                  className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 md:px-2 md:py-1.5 text-base md:text-xs font-mono font-bold bg-white border border-slate-300 rounded-lg md:rounded text-slate-900"
                />
              </div>
            )}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-end md:items-center justify-center p-0 md:p-4 overflow-y-auto">
      <div className="bg-white rounded-none md:rounded-xl border-0 md:border md:border-slate-200 shadow-xl w-full h-[100dvh] md:h-auto md:max-w-4xl md:max-h-[94vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="bg-slate-900 text-white px-4 py-3 flex items-start justify-between gap-3 border-b border-slate-800 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
              <h3 className="text-sm sm:text-base font-extrabold tracking-tight truncate">
                {batch.itemName}
              </h3>
              {batch.itemCode && (
                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[11px] border border-slate-700">
                  {batch.itemCode}
                </span>
              )}
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${getQualityBadgeClass(
                  liveQualityPct
                )}`}
              >
                Batch Quality:{" "}
                {liveQualityPct !== null ? `${liveQualityPct}%` : "Pending"}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-300">
              <span className="font-mono">{formatDisplayDate(batch.logDate)}</span>
              <span>·</span>
              <span>{batch.shift}</span>
              <span>·</span>
              <span className="font-semibold text-white">{batch.line}</span>
              <span>·</span>
              <span className="px-2 py-0.5 rounded bg-teal-950/80 border border-teal-500/40 text-teal-200 font-bold">
                Batch Qty (Pre-QC): {batch.batchQty} pcs
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          {batch.inspection &&
            batch.inspection.batchQty !== batch.batchQty && (
              <div className="bg-amber-50 border border-amber-300 rounded-lg p-2.5 text-xs text-amber-900 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Pre-QC production changed from{" "}
                  <strong>{batch.inspection.batchQty} pcs</strong> to{" "}
                  <strong>{batch.batchQty} pcs</strong> since last inspection.
                  Please verify counts below.
                </span>
              </div>
            )}

          {formError && (
            <div className="bg-rose-50 border border-rose-300 rounded-lg p-2.5 text-xs font-semibold text-rose-800 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {/* Section A: Batch Inspection Counts & Inspector */}
          <div className="bg-slate-50 rounded-lg border border-slate-200 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                Section A — Batch Inspection Counts & Inspector
              </h4>
              <button
                type="button"
                onClick={handleAllPassed}
                className="min-h-[40px] md:min-h-0 px-3 py-1.5 md:px-2.5 md:py-1 rounded-lg md:rounded bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold flex items-center gap-1.5 transition-colors shadow-2xs cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  All Passed ({batch.batchQty}/{batch.batchQty})
                </span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="lg:col-span-2 min-w-0">
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  QC Inspector Name <span className="text-rose-500">*</span>
                </label>
                {showAddInspector ? (
                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 min-w-0">
                    <input
                      type="text"
                      inputMode="text"
                      value={newInspectorInput}
                      onChange={(e) => setNewInspectorInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddInspectorInline();
                        }
                      }}
                      placeholder="Enter inspector name..."
                      className="flex-1 min-w-[140px] min-h-[44px] md:min-h-0 px-2.5 py-2 md:py-1.5 text-base md:text-xs bg-white border border-teal-400 rounded-lg md:rounded-md text-slate-900 focus:outline-none focus:border-teal-600"
                      autoFocus
                    />
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isAddingInspector || !newInspectorInput.trim()}
                        onClick={handleAddInspectorInline}
                        className="min-h-[44px] md:min-h-0 px-3 py-2 md:px-2.5 md:py-1.5 rounded-lg md:rounded-md bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                      >
                        {isAddingInspector ? "Saving..." : "Save"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAddInspector(false);
                          setNewInspectorInput("");
                        }}
                        className="min-h-[44px] md:min-h-0 px-2.5 py-2 md:px-2 md:py-1.5 rounded-lg md:rounded-md border border-slate-300 bg-white text-slate-600 text-xs font-semibold hover:bg-slate-100 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 min-w-0">
                    <select
                      value={inspectorName}
                      onChange={(e) => setInspectorName(e.target.value)}
                      className="flex-1 min-w-0 w-0 max-w-full truncate min-h-[44px] md:min-h-0 px-2.5 py-2 md:py-1.5 text-base md:text-xs font-semibold bg-white border border-slate-300 rounded-lg md:rounded-md text-slate-900 focus:outline-none focus:border-teal-600"
                    >
                      <option value="">-- Select QC Inspector --</option>
                      {inspectorOptions.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddInspector(true);
                        setNewInspectorInput("");
                      }}
                      className="min-h-[44px] md:min-h-0 px-3 py-2 md:px-2.5 md:py-1.5 rounded-lg md:rounded-md bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                      title="Add new QC Inspector"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add</span>
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-[11px] font-bold text-emerald-700 mb-1">
                  Passed Qty (pcs)
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  min={0}
                  max={batch.batchQty}
                  value={passedQty}
                  onChange={(e) =>
                    setPassedQty(
                      Math.max(0, Math.round(Number(e.target.value) || 0))
                    )
                  }
                  className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 md:py-1.5 text-base md:text-xs font-mono font-bold bg-white border border-emerald-300 rounded-lg md:rounded-md text-emerald-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-amber-700 mb-1">
                  Rework Qty (pcs)
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  min={0}
                  max={batch.batchQty}
                  value={reworkQty}
                  onChange={(e) => {
                    const nextRework = Math.max(
                      0,
                      Math.round(Number(e.target.value) || 0)
                    );
                    setReworkQty(nextRework);
                    const nextPassed = Math.max(
                      0,
                      batch.batchQty - nextRework - scrapQty
                    );
                    setPassedQty(nextPassed);
                  }}
                  className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 md:py-1.5 text-base md:text-xs font-mono font-bold bg-white border border-amber-300 rounded-lg md:rounded-md text-amber-900 focus:outline-none focus:border-amber-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-rose-700 mb-1">
                  Rejected Qty (pcs)
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  min={0}
                  max={batch.batchQty}
                  value={scrapQty}
                  onChange={(e) => {
                    const nextRejected = Math.max(
                      0,
                      Math.round(Number(e.target.value) || 0)
                    );
                    setScrapQty(nextRejected);
                    const nextPassed = Math.max(
                      0,
                      batch.batchQty - reworkQty - nextRejected
                    );
                    setPassedQty(nextPassed);
                  }}
                  className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 md:py-1.5 text-base md:text-xs font-mono font-bold bg-white border border-rose-300 rounded-lg md:rounded-md text-rose-900 focus:outline-none focus:border-rose-600"
                />
              </div>
            </div>

            {/* Live Balance Bar */}
            <div
              className={`rounded-md border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs ${
                inspectedQty === batch.batchQty
                  ? "bg-teal-50/70 border-teal-200 text-teal-900"
                  : inspectedQty > batch.batchQty
                    ? "bg-rose-50 border-rose-300 text-rose-900"
                    : "bg-amber-50 border-amber-200 text-amber-900"
              }`}
            >
              <div className="font-mono">
                Passed (<strong>{passedQty}</strong>) + Rework (
                <strong>{reworkQty}</strong>) + Rejected (
                <strong>{scrapQty}</strong>) = <strong>{inspectedQty}</strong>{" "}
                / {batch.batchQty} Inspected
              </div>
              <div className="font-bold flex items-center gap-2">
                <span className={OEE_METRIC_COLORS.quality.textClass}>
                  Batch Quality:{" "}
                  {liveQualityPct !== null ? `${liveQualityPct}%` : "—"}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Inspection Remarks (Optional)
              </label>
              <input
                type="text"
                inputMode="text"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Notes on visual check, gauge readings, or hold status..."
                className="w-full min-h-[44px] md:min-h-0 px-2.5 py-2 md:py-1.5 text-base md:text-xs bg-white border border-slate-300 rounded-lg md:rounded-md text-slate-900 focus:outline-none focus:border-slate-700"
              />
            </div>
          </div>

          {/* Section B: Rework Sets Traceability (Multi-Operation / Machine) */}
          {reworkQty > 0 && (
            <div className="bg-white rounded-lg border border-amber-300 overflow-hidden shadow-2xs">
              <div className="bg-amber-50/90 border-b border-amber-200 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-extrabold uppercase tracking-wider text-amber-950 flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5 text-amber-600" />
                    <span>
                      Section B — Rework Sets (Multi-Operation / Machine Trace)
                    </span>
                  </h4>
                  <p className="text-[11px] text-amber-900/80 mt-0.5">
                    Allocated:{" "}
                    <strong
                      className={
                        remainingRework === 0
                          ? "text-emerald-700"
                          : "text-amber-800"
                      }
                    >
                      {attributedRework} / {reworkQty} Rework pcs
                    </strong>
                    {remainingRework > 0 && (
                      <span className="ml-2 font-semibold text-amber-800">
                        (Remaining: {remainingRework})
                      </span>
                    )}
                    {remainingRework < 0 && (
                      <span className="ml-2 font-semibold text-rose-700">
                        (Over by {Math.abs(remainingRework)})
                      </span>
                    )}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleAddReworkSet}
                  className="min-h-[42px] md:min-h-0 px-3 py-2 md:px-2.5 md:py-1.5 rounded-lg md:rounded bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Rework Set</span>
                </button>
              </div>
              <div className="p-3.5">{renderReworkSets()}</div>
            </div>
          )}

          {/* Section C: Rejected Items Traceability */}
          {scrapQty > 0 && (
            <div className="bg-white rounded-lg border border-rose-300 overflow-hidden shadow-2xs">
              <div className="bg-rose-50/90 border-b border-rose-200 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-extrabold uppercase tracking-wider text-rose-950 flex items-center gap-1.5">
                    <XCircle className="w-3.5 h-3.5 text-rose-600" />
                    <span>
                      Section C — Rejected Items (Operation & Machine Trace)
                    </span>
                  </h4>
                  <p className="text-[11px] text-rose-900/80 mt-0.5">
                    Attributed:{" "}
                    <strong
                      className={
                        remainingRejected === 0
                          ? "text-emerald-700"
                          : "text-rose-800"
                      }
                    >
                      {attributedRejected} / {scrapQty} Rejected pcs
                    </strong>
                    {remainingRejected > 0 && (
                      <span className="ml-2 font-semibold text-rose-800">
                        (Remaining: {remainingRejected})
                      </span>
                    )}
                    {remainingRejected < 0 && (
                      <span className="ml-2 font-semibold text-rose-700">
                        (Over by {Math.abs(remainingRejected)})
                      </span>
                    )}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleAddRejectedRow}
                  className="min-h-[42px] md:min-h-0 px-3 py-2 md:px-2.5 md:py-1.5 rounded-lg md:rounded bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Rejected Trace</span>
                </button>
              </div>
              <div className="p-3.5">{renderRejectedRows()}</div>
            </div>
          )}
        </div>

        {/* Sticky Safe-Area Footer Actions */}
        <div className="px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="min-h-[44px] md:min-h-0 px-3.5 py-2 md:px-3 md:py-1.5 rounded-lg md:rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
          >
            Cancel
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleSave("in_progress")}
              className="min-h-[44px] md:min-h-0 px-3.5 py-2 md:px-3 md:py-1.5 rounded-lg md:rounded-md border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
            >
              {isSaving && <Spinner size="xs" />}
              <span>{isSaving ? "Saving..." : "Save Draft"}</span>
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleSave("completed")}
              className="min-h-[44px] md:min-h-0 px-4 py-2 md:py-1.5 rounded-lg md:rounded-md bg-teal-600 hover:bg-teal-700 text-white text-xs font-extrabold flex items-center gap-1.5 transition-colors shadow-2xs disabled:opacity-50 cursor-pointer"
            >
              {isSaving ? <Spinner size="xs" /> : <CheckCircle2 className="w-4 h-4" />}
              <span>{isSaving ? "Saving..." : "Complete QC"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
