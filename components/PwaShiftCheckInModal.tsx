"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Calendar,
  Check,
  ClipboardCheck,
  Clock,
  Factory,
  Layers,
  Pencil,
  Plus,
  ShieldCheck,
  UserCheck,
  X,
} from "lucide-react";
import { QcInspector, ShiftIncharge, ShiftType } from "@/types";
import { getSupervisorDropdownOptions } from "@/actions/shiftActions";
import { addQcInspector, getQcReferenceLists } from "@/actions/qualityActions";
import { DatePickerInput } from "@/components/DatePickerInput";
import { Spinner } from "@/components/LoadingIndicators";

export type PwaDepartment = "production" | "quality";

export const PWA_DEPARTMENT_STORAGE_KEY = "neco_pwa_department";
export const PWA_SUPERVISOR_STORAGE_KEY = "neco_pwa_supervisor_name";
export const PWA_LAST_LINE_STORAGE_KEY = "neco_pwa_last_line";
export const PWA_SESSION_CHECKED_IN_KEY = "neco_pwa_session_checked_in";
export const PWA_QC_INSPECTOR_STORAGE_KEY = "neco_qc_last_inspector";
export const LEGACY_QC_INSPECTOR_STORAGE_KEY = "qc_last_inspector_name";

export interface PwaCheckInPayload {
  department: PwaDepartment;
  supervisorName: string;
  qcInspectorName: string;
  date: string;
  shift: ShiftType;
  line: string;
}

interface PwaShiftCheckInModalProps {
  isOpen: boolean;
  mode?: "startup" | "switch";
  canCancel?: boolean;
  canDismiss?: boolean;
  onClose: () => void;
  shiftIncharges: ShiftIncharge[];
  usedShiftIncharges?: string[];
  availableShifts: ShiftType[];
  availableLines: string[];
  defaultDate: string;
  defaultShift: ShiftType;
  defaultLine: string;
  defaultDepartment?: PwaDepartment | null;
  initialSupervisorName: string;
  initialQcInspectorName?: string;
  onConfirmCheckIn: (params: PwaCheckInPayload) => Promise<void>;
}

function persistQcInspectorLocally(name: string) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(PWA_QC_INSPECTOR_STORAGE_KEY, name);
    localStorage.setItem(LEGACY_QC_INSPECTOR_STORAGE_KEY, name);
  } catch {
    // ignore storage errors
  }
}

function readStoredQcInspector(): string {
  if (typeof window === "undefined") return "";
  try {
    return (
      localStorage.getItem(PWA_QC_INSPECTOR_STORAGE_KEY) ||
      localStorage.getItem(LEGACY_QC_INSPECTOR_STORAGE_KEY) ||
      ""
    ).trim();
  } catch {
    return "";
  }
}

export function PwaShiftCheckInModal({
  isOpen,
  mode = "startup",
  canCancel,
  canDismiss,
  onClose,
  shiftIncharges,
  usedShiftIncharges = [],
  availableShifts,
  availableLines,
  defaultDate,
  defaultShift,
  defaultLine,
  defaultDepartment = null,
  initialSupervisorName,
  initialQcInspectorName = "",
  onConfirmCheckIn,
}: PwaShiftCheckInModalProps) {
  const allowCancel = Boolean(
    canCancel ?? canDismiss ?? mode === "switch"
  );

  const [department, setDepartment] = useState<PwaDepartment>("production");
  const [step, setStep] = useState<"role" | "welcome" | "checkin">("role");
  const [savedNameOnPhone, setSavedNameOnPhone] = useState<string>("");
  const [isEditingName, setIsEditingName] = useState<boolean>(false);

  const [selectedName, setSelectedName] = useState<string>("");
  const [customNameInput, setCustomNameInput] = useState<string>("");
  const [date, setDate] = useState<string>(defaultDate);
  const [shift, setShift] = useState<ShiftType>(defaultShift);
  const [line, setLine] = useState<string>(defaultLine);

  // QC Inspector state
  const [qcInspectors, setQcInspectors] = useState<QcInspector[]>([]);
  const [isLoadingQcInspectors, setIsLoadingQcInspectors] =
    useState<boolean>(false);
  const [selectedQcInspector, setSelectedQcInspector] = useState<string>("");
  const [isAddingQcInspector, setIsAddingQcInspector] = useState<boolean>(false);
  const [newQcInspectorInput, setNewQcInspectorInput] = useState<string>("");
  const [isSavingNewInspector, setIsSavingNewInspector] =
    useState<boolean>(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [liveMasterNames, setLiveMasterNames] = useState<string[]>([]);
  const [liveUsedNames, setLiveUsedNames] = useState<string[]>([]);
  const [isLoadingOptions, setIsLoadingOptions] = useState<boolean>(false);
  const wasOpenRef = useRef<boolean>(false);
  const customNameInputRef = useRef<HTMLInputElement | null>(null);
  const newQcInspectorInputRef = useRef<HTMLInputElement | null>(null);

  const { preUsedOptions, directoryOnlyOptions, allOptions } = useMemo(() => {
    const inactiveSet = new Set<string>();
    const activeMasterList: string[] = [];
    const seenMaster = new Set<string>();

    for (const s of shiftIncharges || []) {
      const clean = (s.name || "").trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (s.isActive === false) {
        inactiveSet.add(key);
        continue;
      }
      if (!seenMaster.has(key)) {
        seenMaster.add(key);
        activeMasterList.push(clean);
      }
    }
    for (const liveName of liveMasterNames) {
      const clean = (liveName || "").trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (inactiveSet.has(key) || seenMaster.has(key)) continue;
      seenMaster.add(key);
      activeMasterList.push(clean);
    }

    const preUsed: string[] = [];
    const seenAll = new Set<string>();

    const initialClean = (initialSupervisorName || "").trim();
    if (initialClean && !inactiveSet.has(initialClean.toLowerCase())) {
      seenAll.add(initialClean.toLowerCase());
      preUsed.push(initialClean);
    }

    for (const u of [...liveUsedNames, ...(usedShiftIncharges || [])]) {
      const clean = (u || "").trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (inactiveSet.has(key) || seenAll.has(key)) continue;
      seenAll.add(key);
      preUsed.push(clean);
    }

    const dirOnly: string[] = [];
    for (const masterName of activeMasterList) {
      const key = masterName.toLowerCase();
      if (!seenAll.has(key)) {
        seenAll.add(key);
        dirOnly.push(masterName);
      }
    }
    dirOnly.sort((a, b) => a.localeCompare(b));

    return {
      preUsedOptions: preUsed,
      directoryOnlyOptions: dirOnly,
      allOptions: [...preUsed, ...dirOnly],
    };
  }, [
    shiftIncharges,
    usedShiftIncharges,
    liveMasterNames,
    liveUsedNames,
    initialSupervisorName,
  ]);

  // Fetch fresh uncached supervisor options whenever modal opens for Production
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setIsLoadingOptions(true);
    getSupervisorDropdownOptions()
      .then((res) => {
        if (!active || !res) return;
        setLiveMasterNames(res.shiftIncharges || []);
        setLiveUsedNames(res.usedShiftIncharges || []);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setIsLoadingOptions(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  // Fetch QC Inspectors whenever modal is open with Quality selected (or on switch/role step)
  useEffect(() => {
    if (!isOpen) return;
    if (department !== "quality" && step !== "role") return;
    let active = true;
    setIsLoadingQcInspectors(true);
    getQcReferenceLists()
      .then((res) => {
        if (!active || !res) return;
        setQcInspectors(res.inspectors || []);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setIsLoadingQcInspectors(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, department, step]);

  // Hydrate onboarding / check-in state cleanly ONLY when modal transitions closed -> open
  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    setErrorMsg(null);
    setIsEditingName(false);
    setIsAddingQcInspector(false);
    setNewQcInspectorInput("");

    let storedDept: PwaDepartment | null = defaultDepartment ?? null;
    let storedName = "";
    let storedLine = "";
    let storedQcName = initialQcInspectorName.trim();

    if (typeof window !== "undefined") {
      try {
        const rawDept = localStorage.getItem(PWA_DEPARTMENT_STORAGE_KEY);
        if (rawDept === "production" || rawDept === "quality") {
          storedDept = rawDept;
        }
        storedName = (
          localStorage.getItem(PWA_SUPERVISOR_STORAGE_KEY) || ""
        ).trim();
        storedLine = (
          localStorage.getItem(PWA_LAST_LINE_STORAGE_KEY) || ""
        ).trim();
        if (!storedQcName) {
          storedQcName = readStoredQcInspector();
        }
      } catch {
        // ignore storage errors
      }
    }

    const effectiveName =
      mode === "switch"
        ? initialSupervisorName.trim() || storedName
        : storedName;
    setSavedNameOnPhone(effectiveName);
    setSelectedQcInspector(storedQcName);

    if (effectiveName) {
      const matched = allOptions.find(
        (o) => o.toLowerCase() === effectiveName.toLowerCase()
      );
      setSelectedName(matched || "");
      setCustomNameInput(matched ? "" : effectiveName);
    } else {
      const initialClean = initialSupervisorName.trim();
      const matchedInitial = initialClean
        ? allOptions.find(
            (o) => o.toLowerCase() === initialClean.toLowerCase()
          )
        : undefined;
      setSelectedName(matchedInitial || initialClean || "");
      setCustomNameInput("");
    }

    if (mode === "switch") {
      const activeDept = storedDept || "production";
      setDepartment(activeDept);
      setStep(activeDept === "production" && !effectiveName ? "welcome" : "checkin");
    } else if (!storedDept) {
      setDepartment("production");
      setStep("role");
    } else {
      setDepartment(storedDept);
      if (storedDept === "quality") {
        setStep("checkin");
      } else {
        setStep(effectiveName ? "checkin" : "welcome");
      }
    }

    setDate(defaultDate);
    setShift(defaultShift);
    const resolvedLine =
      mode === "switch"
        ? defaultLine
        : storedLine && availableLines.includes(storedLine)
          ? storedLine
          : defaultLine;
    setLine(resolvedLine);
  }, [
    isOpen,
    mode,
    defaultDate,
    defaultShift,
    defaultLine,
    defaultDepartment,
    availableLines,
    initialSupervisorName,
    initialQcInspectorName,
    allOptions,
  ]);

  // Allow Escape key to dismiss cleanly in switch/cancelable mode
  useEffect(() => {
    if (!isOpen || !allowCancel || isSubmitting) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, allowCancel, isSubmitting, onClose]);

  const activeInspectorOptions = useMemo(() => {
    const list = qcInspectors
      .filter((i) => i.isActive !== false && i.name.trim())
      .map((i) => i.name.trim());
    const cleanSelected = selectedQcInspector.trim();
    if (
      cleanSelected &&
      !list.some((n) => n.toLowerCase() === cleanSelected.toLowerCase())
    ) {
      return [cleanSelected, ...list];
    }
    return list;
  }, [qcInspectors, selectedQcInspector]);

  if (!isOpen) return null;

  const resolveEnteredName = (): string => {
    const custom = customNameInput.trim();
    if (custom) return custom;
    return selectedName.trim();
  };

  const handleChooseDepartment = (chosen: PwaDepartment) => {
    setErrorMsg(null);
    setDepartment(chosen);
    try {
      localStorage.setItem(PWA_DEPARTMENT_STORAGE_KEY, chosen);
    } catch {
      // ignore
    }
    if (chosen === "quality") {
      setStep("checkin");
    } else {
      setStep(savedNameOnPhone ? "checkin" : "welcome");
    }
  };

  const handleSaveNameStep = () => {
    const clean = resolveEnteredName();
    if (!clean) {
      setErrorMsg("Please select or type your Supervisor name to continue.");
      return;
    }
    setErrorMsg(null);
    try {
      localStorage.setItem(PWA_SUPERVISOR_STORAGE_KEY, clean);
      localStorage.setItem(PWA_DEPARTMENT_STORAGE_KEY, "production");
    } catch {
      // ignore storage errors
    }
    setSavedNameOnPhone(clean);
    setStep("checkin");
    setIsEditingName(false);
  };

  const handleSaveEditedName = () => {
    const clean = resolveEnteredName();
    if (!clean) {
      setErrorMsg("Please select or type a valid Supervisor name.");
      return;
    }
    setErrorMsg(null);
    try {
      localStorage.setItem(PWA_SUPERVISOR_STORAGE_KEY, clean);
    } catch {
      // ignore storage errors
    }
    setSavedNameOnPhone(clean);
    setIsEditingName(false);
  };

  const handleAddInlineQcInspector = async () => {
    const clean = newQcInspectorInput.trim();
    if (!clean) {
      setErrorMsg("Please type the QC Inspector name to add.");
      return;
    }
    setErrorMsg(null);
    setIsSavingNewInspector(true);
    try {
      const created = await addQcInspector(clean);
      setQcInspectors((prev) => {
        const exists = prev.some(
          (i) => i.name.toLowerCase() === created.name.toLowerCase()
        );
        if (exists) return prev;
        return [...prev, created].sort((a, b) => a.name.localeCompare(b.name));
      });
      setSelectedQcInspector(created.name);
      persistQcInspectorLocally(created.name);
      setNewQcInspectorInput("");
      setIsAddingQcInspector(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not save QC Inspector."
      );
    } finally {
      setIsSavingNewInspector(false);
    }
  };

  const handleConfirmQuality = async () => {
    let resolvedInspector = (
      isAddingQcInspector
        ? newQcInspectorInput.trim() || selectedQcInspector
        : selectedQcInspector
    ).trim();

    if (!resolvedInspector) {
      setErrorMsg("Please select or add your QC Inspector name to continue.");
      return;
    }

    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      if (isAddingQcInspector && newQcInspectorInput.trim()) {
        try {
          const created = await addQcInspector(resolvedInspector);
          resolvedInspector = created.name;
        } catch {
          // Non-fatal: still allow local inspector check-in
        }
      }
      persistQcInspectorLocally(resolvedInspector);
      try {
        localStorage.setItem(PWA_DEPARTMENT_STORAGE_KEY, "quality");
      } catch {
        // ignore
      }
      await onConfirmCheckIn({
        department: "quality",
        supervisorName: savedNameOnPhone,
        qcInspectorName: resolvedInspector,
        date,
        shift,
        line,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not open Quality Dashboard. Please try again."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleContinueToMachines = async () => {
    if (department === "quality") {
      await handleConfirmQuality();
      return;
    }

    const activeSupervisor = (
      isEditingName ? resolveEnteredName() : savedNameOnPhone
    ).trim();
    if (!activeSupervisor) {
      setErrorMsg("Please enter a Supervisor name.");
      return;
    }
    if (!date) {
      setErrorMsg("Please choose a Log Date.");
      return;
    }
    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      try {
        localStorage.setItem(PWA_DEPARTMENT_STORAGE_KEY, "production");
      } catch {
        // ignore
      }
      await onConfirmCheckIn({
        department: "production",
        supervisorName: activeSupervisor,
        qcInspectorName: selectedQcInspector,
        date,
        shift,
        line,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not start shift. Please try again."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderNamePickerFields = () => (
    <div className="space-y-3">
      <div>
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-600">
            Select Current Supervisor
          </label>
          {isLoadingOptions && (
            <span className="text-[10px] font-semibold text-teal-700 animate-pulse">
              Loading list...
            </span>
          )}
        </div>
        <select
          value={selectedName}
          onChange={(e) => {
            const val = e.target.value;
            if (val === "__TYPE_NEW__") {
              setSelectedName("");
              setErrorMsg(null);
              setTimeout(() => customNameInputRef.current?.focus(), 0);
              return;
            }
            setSelectedName(val);
            if (val) setCustomNameInput("");
            setErrorMsg(null);
          }}
          className="w-full min-h-[44px] px-3 py-2 text-base font-semibold bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-600"
        >
          <option value="">-- Choose Supervisor from List --</option>
          {preUsedOptions.length > 0 && (
            <optgroup label="Pre-Used / Recent Supervisors">
              {preUsedOptions.map((name) => (
                <option key={`pre-${name}`} value={name}>
                  {name}
                </option>
              ))}
            </optgroup>
          )}
          {directoryOnlyOptions.length > 0 && (
            <optgroup label="All Shift / Line Incharges">
              {directoryOnlyOptions.map((name) => (
                <option key={`dir-${name}`} value={name}>
                  {name}
                </option>
              ))}
            </optgroup>
          )}
          {allOptions.length === 0 && !isLoadingOptions && (
            <option value="__EMPTY__" disabled>
              No saved supervisors yet — type below
            </option>
          )}
          <option value="__TYPE_NEW__" className="font-semibold text-teal-700">
            + Type / Add New Supervisor...
          </option>
        </select>
      </div>

      <div>
        <label className="block text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">
          Or type your name
        </label>
        <input
          ref={customNameInputRef}
          type="text"
          inputMode="text"
          enterKeyHint="done"
          value={customNameInput}
          onChange={(e) => {
            setCustomNameInput(e.target.value);
            if (e.target.value.trim()) setSelectedName("");
            setErrorMsg(null);
          }}
          placeholder="e.g. Rajesh Kumar"
          className="w-full min-h-[44px] px-3 py-2 text-base font-medium bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-600"
        />
      </div>
    </div>
  );

  const headerTitle =
    step === "role"
      ? "Select Your Department"
      : step === "welcome"
        ? "Welcome to NECO Floor"
        : department === "quality"
          ? mode === "switch"
            ? "Switch Role / Inspector"
            : "Quality Control Check-In"
          : mode === "switch"
            ? "Switch Shift / Line"
            : "Start Your Shift";

  const headerSubtitle =
    step === "role"
      ? "Choose Production or Quality (QC) workspace"
      : step === "welcome"
        ? "One-time supervisor setup on this phone"
        : department === "quality"
          ? "Confirm QC Inspector before inspecting batches"
          : mode === "switch"
            ? "Change Department, Date, Shift, Line, or Supervisor"
            : "Confirm Date, Shift & Line before entering data";

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
      onClick={() => {
        if (allowCancel && !isSubmitting) onClose();
      }}
    >
      <div
        className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[94dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Dark Slate Industrial Header */}
        <div className="bg-slate-900 text-white px-4 py-3.5 flex items-center justify-between gap-3 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border ${
                department === "quality" && step !== "role"
                  ? "bg-amber-500/15 border-amber-400/40"
                  : "bg-teal-500/15 border-teal-400/40"
              }`}
            >
              {department === "quality" && step !== "role" ? (
                <ClipboardCheck className="w-5 h-5 text-amber-400" />
              ) : (
                <ShieldCheck className="w-5 h-5 text-teal-400" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-extrabold tracking-tight truncate">
                {headerTitle}
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                {headerSubtitle}
              </p>
            </div>
          </div>

          {allowCancel && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer disabled:opacity-50"
              aria-label="Close check-in dialog"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-300 text-rose-800 text-xs font-semibold">
              {errorMsg}
            </div>
          )}

          {/* Department Segmented Toggle when already past Step 1 */}
          {step !== "role" && (
            <div className="bg-slate-100 p-1 rounded-xl border border-slate-200 grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleChooseDepartment("production")}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  department === "production"
                    ? "bg-slate-900 text-white shadow-xs"
                    : "text-slate-600 hover:text-slate-900 hover:bg-white/60"
                }`}
              >
                <Factory className="w-3.5 h-3.5" />
                <span>Production</span>
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleChooseDepartment("quality")}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  department === "quality"
                    ? "bg-teal-700 text-white shadow-xs"
                    : "text-slate-600 hover:text-slate-900 hover:bg-white/60"
                }`}
              >
                <ClipboardCheck className="w-3.5 h-3.5" />
                <span>Quality (QC)</span>
              </button>
            </div>
          )}

          {step === "role" ? (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => handleChooseDepartment("production")}
                className="w-full p-4 rounded-xl border-2 border-slate-200 hover:border-slate-900 bg-white hover:bg-slate-50 text-left transition-all flex items-start gap-3.5 cursor-pointer group"
              >
                <div className="w-11 h-11 rounded-xl bg-slate-900 text-emerald-400 flex items-center justify-center shrink-0 shadow-xs">
                  <Factory className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base font-extrabold text-slate-900">
                      Production Department
                    </span>
                    <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-slate-900 shrink-0" />
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    Enter machine production, downtime &amp; shift logs across
                    lines, and view Analytics.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleChooseDepartment("quality")}
                className="w-full p-4 rounded-xl border-2 border-teal-200 hover:border-teal-700 bg-teal-50/40 hover:bg-teal-50 text-left transition-all flex items-start gap-3.5 cursor-pointer group"
              >
                <div className="w-11 h-11 rounded-xl bg-teal-700 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <ClipboardCheck className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base font-extrabold text-slate-900">
                      Quality Department (QC)
                    </span>
                    <ArrowRight className="w-4 h-4 text-teal-600 group-hover:text-teal-800 shrink-0" />
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    Inspect shift batches, trace Rework Sets &amp; Rejected
                    items, and view Analytics.
                  </p>
                </div>
              </button>
            </div>
          ) : department === "quality" ? (
            <div className="space-y-4">
              <div className="bg-teal-50 border border-teal-200 rounded-xl p-3.5">
                <p className="text-sm font-bold text-teal-950">
                  Quality Inspection Mode
                </p>
                <p className="text-xs text-teal-800 mt-1">
                  Inspect completed batches across all lines, assign Rework Sets
                  &amp; Rejected quantities, and track OEE Quality %.
                </p>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                    QC Inspector Name
                  </label>
                  {isLoadingQcInspectors && (
                    <span className="text-[10px] font-semibold text-teal-700 animate-pulse">
                      Loading inspectors...
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 min-w-0">
                  <select
                    value={selectedQcInspector}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedQcInspector(val);
                      if (val) persistQcInspectorLocally(val);
                      setErrorMsg(null);
                    }}
                    className="flex-1 min-w-0 w-0 max-w-full truncate min-h-[44px] px-3 py-2 text-base font-semibold bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-600"
                  >
                    <option value="">-- Select QC Inspector --</option>
                    {activeInspectorOptions.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setIsAddingQcInspector((v) => !v);
                      setErrorMsg(null);
                      setTimeout(() => {
                        newQcInspectorInputRef.current?.focus();
                      }, 0);
                    }}
                    className="min-h-[44px] px-3 py-2 rounded-lg border border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-800 text-xs font-extrabold flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>

                {isAddingQcInspector && (
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                    <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-600">
                      New QC Inspector Name
                    </label>
                    <div className="flex items-center gap-2 min-w-0">
                      <input
                        ref={newQcInspectorInputRef}
                        type="text"
                        inputMode="text"
                        enterKeyHint="done"
                        value={newQcInspectorInput}
                        onChange={(e) => {
                          setNewQcInspectorInput(e.target.value);
                          setErrorMsg(null);
                        }}
                        placeholder="e.g. Amit Verma"
                        className="flex-1 min-w-0 w-0 min-h-[44px] px-3 py-2 text-base font-medium bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-600"
                      />
                      <button
                        type="button"
                        disabled={isSavingNewInspector}
                        onClick={handleAddInlineQcInspector}
                        className="min-h-[44px] px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-extrabold shrink-0 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                      >
                        {isSavingNewInspector && <Spinner size="xs" />}
                        <span>{isSavingNewInspector ? "Saving..." : "Save"}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : step === "welcome" ? (
            <div className="space-y-4">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                <p className="text-sm font-bold text-slate-900">
                  Welcome! What is your name?
                </p>
                <p className="text-xs text-slate-600 mt-1">
                  Your name will be remembered on this phone so starting your
                  shift takes one tap.
                </p>
              </div>

              {renderNamePickerFields()}

              <button
                type="button"
                onClick={handleSaveNameStep}
                className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 active:bg-slate-950 text-white text-base font-extrabold flex items-center justify-center gap-2 transition-colors shadow-sm cursor-pointer"
              >
                <span>Continue</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Supervisor Card with Edit button */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <UserCheck className="w-4 h-4 text-teal-600 shrink-0" />
                    <div className="min-w-0">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block leading-none">
                        Supervisor
                      </span>
                      <p className="text-sm font-extrabold text-slate-900 truncate mt-0.5">
                        {savedNameOnPhone || "Unassigned"}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (!isEditingName) {
                        const matched = allOptions.find(
                          (o) =>
                            o.toLowerCase() === savedNameOnPhone.toLowerCase()
                        );
                        setSelectedName(matched || "");
                        setCustomNameInput(matched ? "" : savedNameOnPhone);
                      }
                      setIsEditingName((v) => !v);
                      setErrorMsg(null);
                    }}
                    className="min-h-[36px] px-3 py-1 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-xs font-bold flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5 text-slate-600" />
                    <span>{isEditingName ? "Cancel" : "Edit"}</span>
                  </button>
                </div>

                {isEditingName && (
                  <div className="pt-2 border-t border-slate-200 space-y-2.5">
                    {renderNamePickerFields()}
                    <button
                      type="button"
                      onClick={handleSaveEditedName}
                      className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-sm font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      <span>Save Name</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Date Picker */}
              <div>
                <label className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">
                  <Calendar className="w-3.5 h-3.5 text-slate-500" />
                  <span>Log Date</span>
                </label>
                <DatePickerInput
                  value={date}
                  onChange={(v) => {
                    if (v) setDate(v);
                  }}
                  aria-label="Log Date"
                  showIcon={false}
                  className="w-full min-h-[44px] px-3 py-2 text-base font-mono font-bold bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-600"
                />
              </div>

              {/* Shift Pills */}
              <div>
                <label className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">
                  <Clock className="w-3.5 h-3.5 text-slate-500" />
                  <span>Shift</span>
                </label>
                <div className="grid grid-cols-1 gap-2">
                  {availableShifts.map((s) => {
                    const isSelected = shift === s;
                    return (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setShift(s)}
                        className={`w-full min-h-[44px] px-3 py-2 rounded-xl border text-left text-sm font-bold flex items-center justify-between transition-colors cursor-pointer ${
                          isSelected
                            ? "bg-slate-900 border-slate-900 text-white shadow-xs"
                            : "bg-white border-slate-300 text-slate-800 hover:bg-slate-50"
                        }`}
                      >
                        <span>{s}</span>
                        {isSelected && (
                          <span className="px-2 py-0.5 rounded bg-emerald-500 text-slate-950 text-[10px] font-extrabold uppercase">
                            Selected
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Line Pills */}
              <div>
                <label className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">
                  <Layers className="w-3.5 h-3.5 text-slate-500" />
                  <span>Production Line</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {availableLines.map((l) => {
                    const isSelected = line === l;
                    return (
                      <button
                        key={l}
                        type="button"
                        onClick={() => setLine(l)}
                        className={`min-h-[44px] px-3 py-2 rounded-xl border text-sm font-bold flex items-center justify-center transition-colors cursor-pointer ${
                          isSelected
                            ? "bg-teal-700 border-teal-700 text-white shadow-xs"
                            : "bg-white border-slate-300 text-slate-800 hover:bg-slate-50"
                        }`}
                      >
                        {l}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer CTA */}
        {(step === "checkin" || (step === "welcome" && allowCancel)) && (
          <div className="p-4 border-t border-slate-200 bg-slate-50 pb-safe shrink-0 flex items-center gap-2.5">
            {allowCancel && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onClose}
                className="min-h-[48px] px-4 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-sm font-bold transition-colors disabled:opacity-50 cursor-pointer shrink-0"
              >
                Cancel
              </button>
            )}
            {step === "checkin" && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleContinueToMachines}
                className={`flex-1 min-h-[48px] px-4 py-3 rounded-xl text-white text-base font-extrabold flex items-center justify-center gap-2 transition-colors shadow-sm disabled:opacity-60 cursor-pointer ${
                  department === "quality"
                    ? "bg-teal-700 hover:bg-teal-800 active:bg-teal-900"
                    : "bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800"
                }`}
              >
                {isSubmitting && <Spinner size="sm" />}
                <span>
                  {department === "quality"
                    ? isSubmitting
                      ? "Opening Quality..."
                      : mode === "switch"
                        ? "Switch to Quality →"
                        : "Open Quality Dashboard →"
                    : isSubmitting
                      ? mode === "switch"
                        ? "Switching..."
                        : "Starting Shift..."
                      : mode === "switch"
                        ? "Switch Shift / Line"
                        : "Continue to Machines →"}
                </span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
