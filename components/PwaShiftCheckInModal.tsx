"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Calendar,
  Check,
  Clock,
  Layers,
  Pencil,
  ShieldCheck,
  UserCheck,
  X,
} from "lucide-react";
import { ShiftIncharge, ShiftType } from "@/types";

export const PWA_SUPERVISOR_STORAGE_KEY = "neco_pwa_supervisor_name";
export const PWA_LAST_LINE_STORAGE_KEY = "neco_pwa_last_line";
export const PWA_SESSION_CHECKED_IN_KEY = "neco_pwa_session_checked_in";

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
  initialSupervisorName: string;
  onConfirmCheckIn: (params: {
    supervisorName: string;
    date: string;
    shift: ShiftType;
    line: string;
  }) => Promise<void>;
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
  initialSupervisorName,
  onConfirmCheckIn,
}: PwaShiftCheckInModalProps) {
  const allowCancel = Boolean(
    canCancel ?? canDismiss ?? mode === "switch"
  );
  const [savedNameOnPhone, setSavedNameOnPhone] = useState<string>("");
  const [step, setStep] = useState<"welcome" | "checkin">("welcome");
  const [isEditingName, setIsEditingName] = useState<boolean>(false);

  const [selectedName, setSelectedName] = useState<string>("");
  const [customNameInput, setCustomNameInput] = useState<string>("");
  const [date, setDate] = useState<string>(defaultDate);
  const [shift, setShift] = useState<ShiftType>(defaultShift);
  const [line, setLine] = useState<string>(defaultLine);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const supervisorOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of shiftIncharges || []) {
      if (s.isActive === false) continue;
      const n = (s.name || "").trim();
      if (n && !map.has(n.toLowerCase())) map.set(n.toLowerCase(), n);
    }
    for (const u of usedShiftIncharges || []) {
      const n = (u || "").trim();
      if (n && !map.has(n.toLowerCase())) map.set(n.toLowerCase(), n);
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
  }, [shiftIncharges, usedShiftIncharges]);

  // Hydrate onboarding / check-in state whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    setIsEditingName(false);

    let storedName = "";
    let storedLine = "";
    if (typeof window !== "undefined") {
      try {
        storedName = (
          localStorage.getItem(PWA_SUPERVISOR_STORAGE_KEY) || ""
        ).trim();
        storedLine = (
          localStorage.getItem(PWA_LAST_LINE_STORAGE_KEY) || ""
        ).trim();
      } catch {
        // ignore storage errors
      }
    }

    const effectiveName =
      mode === "switch"
        ? initialSupervisorName.trim() || storedName
        : storedName || initialSupervisorName.trim();
    setSavedNameOnPhone(effectiveName);

    if (effectiveName) {
      setStep("checkin");
      const inList = supervisorOptions.some(
        (o) => o.toLowerCase() === effectiveName.toLowerCase()
      );
      setSelectedName(inList ? effectiveName : "");
      setCustomNameInput(inList ? "" : effectiveName);
    } else {
      setStep("welcome");
      setSelectedName("");
      setCustomNameInput("");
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
    availableLines,
    initialSupervisorName,
    supervisorOptions,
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

  if (!isOpen) return null;

  const resolveEnteredName = (): string => {
    const custom = customNameInput.trim();
    if (custom) return custom;
    return selectedName.trim();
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

  const handleContinueToMachines = async () => {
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
        localStorage.setItem(PWA_SUPERVISOR_STORAGE_KEY, activeSupervisor);
        if (line) localStorage.setItem(PWA_LAST_LINE_STORAGE_KEY, line);
      } catch {
        // ignore storage errors
      }
      await onConfirmCheckIn({
        supervisorName: activeSupervisor,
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
      {supervisorOptions.length > 0 && (
        <div>
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">
            Select Supervisor
          </label>
          <select
            value={selectedName}
            onChange={(e) => {
              setSelectedName(e.target.value);
              if (e.target.value) setCustomNameInput("");
              setErrorMsg(null);
            }}
            className="w-full min-h-[44px] px-3 py-2 text-base font-semibold bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-600"
          >
            <option value="">-- Choose from list --</option>
            {supervisorOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div>
        <label className="block text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">
          {supervisorOptions.length > 0
            ? "Or type your name"
            : "Your Supervisor Name"}
        </label>
        <input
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
            <div className="w-9 h-9 rounded-lg bg-teal-500/15 border border-teal-400/40 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5 text-teal-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-extrabold tracking-tight truncate">
                {step === "welcome"
                  ? "Welcome to NECO Floor"
                  : mode === "switch"
                    ? "Switch Shift / Line"
                    : "Start Your Shift"}
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                {step === "welcome"
                  ? "One-time supervisor setup on this phone"
                  : mode === "switch"
                    ? "Change Date, Shift, Line, or Supervisor"
                    : "Confirm Date, Shift & Line before entering data"}
              </p>
            </div>
          </div>

          {allowCancel && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer disabled:opacity-50"
              aria-label="Close shift check-in"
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

          {step === "welcome" ? (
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
                        const inList = supervisorOptions.some(
                          (o) =>
                            o.toLowerCase() === savedNameOnPhone.toLowerCase()
                        );
                        setSelectedName(inList ? savedNameOnPhone : "");
                        setCustomNameInput(inList ? "" : savedNameOnPhone);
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
                <input
                  type="date"
                  value={date}
                  onChange={(e) => {
                    if (e.target.value) setDate(e.target.value);
                  }}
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

        {/* Footer CTA for Step 2 */}
        {step === "checkin" && (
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
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleContinueToMachines}
              className="flex-1 min-h-[48px] px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white text-base font-extrabold flex items-center justify-center gap-2 transition-colors shadow-sm disabled:opacity-60 cursor-pointer"
            >
              <span>
                {isSubmitting
                  ? mode === "switch"
                    ? "Switching..."
                    : "Starting Shift..."
                  : mode === "switch"
                    ? "Switch Shift / Line"
                    : "Continue to Machines →"}
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
