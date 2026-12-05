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
  QcDefectType,
  QcInspector,
} from "@/types";
import { OEE_METRIC_COLORS } from "@/lib/metricColors";
import { useFeedback } from "@/context/FeedbackContext";
import {
  addQcDefectReason,
  addQcInspector,
  saveQcBatchInspection,
} from "@/actions/qualityActions";

const INSPECTOR_STORAGE_KEY = "qc_last_inspector_name";

interface DefectRowDraft {
  localId: string;
  defectType: QcDefectType;
  defectQty: number;
  operation: string;
  machineId: string;
  machineName: string;
  operatorName: string;
  shiftLogId: string | null;
  defectReason: string;
  isCrossShift: boolean;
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
        return localStorage.getItem(INSPECTOR_STORAGE_KEY) || "";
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
  const [defectRows, setDefectRows] = useState<DefectRowDraft[]>(() =>
    (batch.attributions || []).map((a) => ({
      localId: a.id || makeLocalId(),
      defectType: a.defectType,
      defectQty: a.defectQty,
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
        localStorage.setItem(INSPECTOR_STORAGE_KEY, inspectorName.trim());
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
      const op = (item.operation || "").trim();
      if (!op) continue;
      const key = op.toLowerCase();
      if (!shiftSet.has(key) && !result.has(key)) {
        result.set(key, op);
      }
    }

    for (const ct of masterData.cycleTimes || []) {
      if (batch.itemId && ct.itemId !== batch.itemId) continue;
      const op = (ct.operation || "").trim();
      if (!op) continue;
      const key = op.toLowerCase();
      if (!shiftSet.has(key) && !result.has(key)) {
        result.set(key, op);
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

  const makeBlankDefectRow = (
    type: QcDefectType,
    qty: number
  ): DefectRowDraft => {
    const defaultOp = shiftOperations[0] || otherItemOperations[0] || "";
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
      defectType: type,
      defectQty: Math.max(1, qty),
      operation: defaultOp,
      machineId,
      machineName,
      operatorName,
      shiftLogId,
      defectReason: "",
      isCrossShift,
    };
  };

  const reworkRows = useMemo(
    () => defectRows.filter((r) => r.defectType === "rework"),
    [defectRows]
  );
  const rejectedRows = useMemo(
    () => defectRows.filter((r) => r.defectType === "scrap"),
    [defectRows]
  );

  const attributedRework = useMemo(
    () =>
      reworkRows.reduce(
        (sum, r) => sum + Math.max(0, Number(r.defectQty) || 0),
        0
      ),
    [reworkRows]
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

  // Auto-seed 1 trace row when Rework rises > 0 and Section B has none
  useEffect(() => {
    if (reworkQty > 0 && reworkRows.length === 0) {
      setDefectRows((prev) => [
        ...prev,
        makeBlankDefectRow("rework", reworkQty),
      ]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reworkQty]);

  // Auto-seed 1 trace row when Rejected rises > 0 and Section C has none
  useEffect(() => {
    if (scrapQty > 0 && rejectedRows.length === 0) {
      setDefectRows((prev) => [
        ...prev,
        makeBlankDefectRow("scrap", scrapQty),
      ]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrapQty]);

  const handleAllPassed = () => {
    setPassedQty(batch.batchQty);
    setReworkQty(0);
    setScrapQty(0);
    setDefectRows([]);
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
      setDefectRows((prev) =>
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

  const handleAddTraceRow = (type: QcDefectType) => {
    const rem =
      type === "rework"
        ? Math.max(1, remainingRework)
        : Math.max(1, remainingRejected);
    setDefectRows((prev) => [...prev, makeBlankDefectRow(type, rem)]);
  };

  const handleOperationChange = (localId: string, nextOp: string) => {
    const opCandidates = getCandidatesForOp(nextOp);
    setDefectRows((prev) =>
      prev.map((row) => {
        if (row.localId !== localId) return row;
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
      })
    );
  };

  const handleMachineSelect = (localId: string, encodedVal: string) => {
    setDefectRows((prev) =>
      prev.map((row) => {
        if (row.localId !== localId) return row;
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
      })
    );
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

    const activeReworkRows =
      reworkQty > 0
        ? reworkRows.filter((d) => (Number(d.defectQty) || 0) > 0)
        : [];
    const activeRejectedRows =
      scrapQty > 0
        ? rejectedRows.filter((d) => (Number(d.defectQty) || 0) > 0)
        : [];
    const activeDefectRows = [...activeReworkRows, ...activeRejectedRows];

    if (attributedRework > reworkQty) {
      setFormError(
        `Section B attributed Rework (${attributedRework}) exceeds Rework Qty (${reworkQty}).`
      );
      return;
    }
    if (attributedRejected > scrapQty) {
      setFormError(
        `Section C attributed Rejected (${attributedRejected}) exceeds Rejected Qty (${scrapQty}).`
      );
      return;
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
          `Section B (Rework) traceability incomplete: attributed ${attributedRework} of ${reworkQty} Rework pcs.`
        );
        return;
      }
      if (attributedRejected !== scrapQty) {
        setFormError(
          `Section C (Rejected) traceability incomplete: attributed ${attributedRejected} of ${scrapQty} Rejected pcs.`
        );
        return;
      }
      for (let idx = 0; idx < activeDefectRows.length; idx++) {
        const d = activeDefectRows[idx];
        if (!d.operation.trim() || !d.machineName.trim()) {
          const sectionLabel =
            d.defectType === "rework" ? "Section B (Rework)" : "Section C (Rejected)";
          setFormError(
            `${sectionLabel} trace row is missing an Operation or Machine.`
          );
          return;
        }
      }
    }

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
            attributions: activeDefectRows.map((d) => ({
              shiftLogId: d.shiftLogId,
              machineId: d.machineId || null,
              machineName: d.machineName,
              operation: d.operation,
              operatorName: d.operatorName,
              defectType: d.defectType,
              defectQty: Number(d.defectQty) || 0,
              defectReason: d.defectReason,
              isCrossShift: d.isCrossShift,
            })),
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

  const renderTraceRows = (
    sectionRows: DefectRowDraft[],
    type: QcDefectType
  ) => {
    const isRework = type === "rework";
    const rowCardBorder = isRework ? "border-amber-200" : "border-rose-200";
    const reasonNames = defectReasons.map((r) => r.name).filter(Boolean);

    return (
      <div className="space-y-2.5">
        {sectionRows.map((row, idx) => {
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
            !reasonNames.some(
              (n) => n.toLowerCase() === curReason.toLowerCase()
            )
              ? [curReason, ...reasonNames]
              : reasonNames;
          const isAddingForThisRow = addingReasonForRowId === row.localId;

          return (
            <div
              key={row.localId}
              className={`p-2.5 rounded-lg border ${rowCardBorder} bg-slate-50/70 space-y-2`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase border ${
                      isRework
                        ? "bg-amber-100 text-amber-900 border-amber-300"
                        : "bg-rose-100 text-rose-900 border-rose-300"
                    }`}
                  >
                    {isRework ? "Rework" : "Rejected"} #{idx + 1}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={row.isCrossShift}
                      onChange={(e) =>
                        setDefectRows((prev) =>
                          prev.map((r) =>
                            r.localId === row.localId
                              ? { ...r, isCrossShift: e.target.checked }
                              : r
                          )
                        )
                      }
                      className="rounded border-slate-300"
                    />
                    <span>Cross-Shift / Carryover</span>
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setDefectRows((prev) =>
                        prev.filter((r) => r.localId !== row.localId)
                      )
                    }
                    className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                    title="Remove trace row"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                {/* Qty */}
                <div className="sm:col-span-2">
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                    Qty (pcs)
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={row.defectQty}
                    onChange={(e) =>
                      setDefectRows((prev) =>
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
                    className="w-full px-2 py-1.5 text-xs font-mono font-bold bg-white border border-slate-300 rounded text-slate-900"
                  />
                </div>

                {/* Operation */}
                <div className="sm:col-span-5">
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                    Operation
                  </label>
                  <select
                    value={row.operation}
                    onChange={(e) =>
                      handleOperationChange(row.localId, e.target.value)
                    }
                    className="w-full px-2 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded text-slate-900"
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
                <div className="sm:col-span-5">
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
                    onChange={(e) =>
                      handleMachineSelect(row.localId, e.target.value)
                    }
                    className="w-full px-2 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded text-slate-900"
                  >
                    <option value="">-- Select Machine --</option>
                    {opCandidates.length > 0 && (
                      <optgroup label="Ran This Operation (This Shift & Line)">
                        {opCandidates.map((c) => (
                          <option
                            key={c.shiftLogId}
                            value={`run:${c.shiftLogId}`}
                          >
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

              {/* Defect Reason Dropdown + Inline Add + Operator Info */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <div className="sm:col-span-8">
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                    Defect Reason Category
                  </label>
                  {isAddingForThisRow ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={newReasonInput}
                        onChange={(e) => setNewReasonInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddDefectReasonInline(row.localId);
                          }
                        }}
                        placeholder="New defect reason (e.g. Oversize bore)..."
                        className="flex-1 px-2 py-1 text-xs bg-white border border-teal-400 rounded text-slate-900 focus:outline-none focus:border-teal-600"
                        autoFocus
                      />
                      <button
                        type="button"
                        disabled={isAddingReason || !newReasonInput.trim()}
                        onClick={() => handleAddDefectReasonInline(row.localId)}
                        className="px-2.5 py-1 rounded bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                      >
                        {isAddingReason ? "Saving..." : "Save"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAddingReasonForRowId(null);
                          setNewReasonInput("");
                        }}
                        className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-600 text-xs font-semibold hover:bg-slate-100 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <select
                        value={row.defectReason}
                        onChange={(e) =>
                          setDefectRows((prev) =>
                            prev.map((r) =>
                              r.localId === row.localId
                                ? { ...r, defectReason: e.target.value }
                                : r
                            )
                          )
                        }
                        className="flex-1 px-2 py-1.5 text-xs bg-white border border-slate-300 rounded text-slate-900 font-medium"
                      >
                        <option value="">-- Select Defect Reason (Optional) --</option>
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
                        className="px-2 py-1.5 rounded bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold flex items-center gap-0.5 shrink-0 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="sm:col-span-4 text-[11px] text-slate-500 truncate pb-1">
                  {row.operatorName ? (
                    <span>
                      Operator:{" "}
                      <strong className="text-slate-700">
                        {row.operatorName}
                      </strong>
                    </span>
                  ) : (
                    <span>Operator: Unassigned</span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-4xl max-h-[94vh] flex flex-col overflow-hidden">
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
              <span className="font-mono">{batch.logDate}</span>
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
                className="px-2.5 py-1 rounded bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold flex items-center gap-1.5 transition-colors shadow-2xs cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  All Passed ({batch.batchQty}/{batch.batchQty})
                </span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="lg:col-span-2">
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  QC Inspector Name <span className="text-rose-500">*</span>
                </label>
                {showAddInspector ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newInspectorInput}
                      onChange={(e) => setNewInspectorInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddInspectorInline();
                        }
                      }}
                      placeholder="Enter inspector name..."
                      className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-teal-400 rounded-md text-slate-900 focus:outline-none focus:border-teal-600"
                      autoFocus
                    />
                    <button
                      type="button"
                      disabled={isAddingInspector || !newInspectorInput.trim()}
                      onClick={handleAddInspectorInline}
                      className="px-2.5 py-1.5 rounded-md bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                    >
                      {isAddingInspector ? "Saving..." : "Save"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddInspector(false);
                        setNewInspectorInput("");
                      }}
                      className="px-2 py-1.5 rounded-md border border-slate-300 bg-white text-slate-600 text-xs font-semibold hover:bg-slate-100 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <select
                      value={inspectorName}
                      onChange={(e) => setInspectorName(e.target.value)}
                      className="flex-1 px-2.5 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-teal-600"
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
                      className="px-2.5 py-1.5 rounded-md bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer"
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
                  min={0}
                  max={batch.batchQty}
                  value={passedQty}
                  onChange={(e) =>
                    setPassedQty(
                      Math.max(0, Math.round(Number(e.target.value) || 0))
                    )
                  }
                  className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-white border border-emerald-300 rounded-md text-emerald-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-amber-700 mb-1">
                  Rework Qty (pcs)
                </label>
                <input
                  type="number"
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
                  className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-white border border-amber-300 rounded-md text-amber-900 focus:outline-none focus:border-amber-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-rose-700 mb-1">
                  Rejected Qty (pcs)
                </label>
                <input
                  type="number"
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
                  className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-white border border-rose-300 rounded-md text-rose-900 focus:outline-none focus:border-rose-600"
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
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Notes on visual check, gauge readings, or hold status..."
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-700"
              />
            </div>
          </div>

          {/* Section B: Rework Items Traceability */}
          {reworkQty > 0 && (
            <div className="bg-white rounded-lg border border-amber-300 overflow-hidden shadow-2xs">
              <div className="bg-amber-50/90 border-b border-amber-200 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-extrabold uppercase tracking-wider text-amber-950 flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5 text-amber-600" />
                    <span>
                      Section B — Rework Items (Operation & Machine Trace)
                    </span>
                  </h4>
                  <p className="text-[11px] text-amber-900/80 mt-0.5">
                    Attributed:{" "}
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
                  onClick={() => handleAddTraceRow("rework")}
                  className="px-2.5 py-1.5 rounded bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Rework Trace</span>
                </button>
              </div>
              <div className="p-3.5">{renderTraceRows(reworkRows, "rework")}</div>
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
                  onClick={() => handleAddTraceRow("scrap")}
                  className="px-2.5 py-1.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Rejected Trace</span>
                </button>
              </div>
              <div className="p-3.5">{renderTraceRows(rejectedRows, "scrap")}</div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
          >
            Cancel
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleSave("in_progress")}
              className="px-3 py-1.5 rounded-md border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
            >
              Save Draft (In Progress)
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleSave("completed")}
              className="px-4 py-1.5 rounded-md bg-teal-600 hover:bg-teal-700 text-white text-xs font-extrabold flex items-center gap-1.5 transition-colors shadow-2xs disabled:opacity-50 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Complete QC Inspection</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
