"use client";
import React, { useMemo, useState } from "react";
import { Check, CheckCircle2, Plus, UserCheck, X } from "lucide-react";
import { ShiftIncharge, ShiftType } from "@/types";
import { addShiftIncharge } from "@/actions/shiftActions";

export interface ShiftInchargeBarProps {
  shiftIncharges?: ShiftIncharge[];
  usedShiftIncharges?: string[];
  value: string;
  savedValue?: string;
  onChange: (name: string) => void;
  onSave?: (nameToSave: string) => Promise<void> | void;
  onRefreshMasterData?: () => Promise<void>;
  selectedShift: ShiftType;
  selectedLine: string;
  isReadOnly?: boolean;
  isSaving?: boolean;
  isLoading?: boolean;
  autoSaveOnSelectOrBlur?: boolean;
  compact?: boolean;
  className?: string;
  inputRef?: React.RefObject<HTMLSelectElement | HTMLInputElement | null>;
  highlightPulse?: boolean;
  isRequiredMissing?: boolean;
}

export const ShiftInchargeBar: React.FC<ShiftInchargeBarProps> = ({
  shiftIncharges = [],
  usedShiftIncharges = [],
  value,
  savedValue,
  onChange,
  onSave,
  onRefreshMasterData,
  selectedShift,
  selectedLine,
  isReadOnly = false,
  isSaving = false,
  isLoading = false,
  autoSaveOnSelectOrBlur = false,
  compact = false,
  className = "",
  inputRef,
  highlightPulse = false,
  isRequiredMissing = false,
}) => {
  const [isAddingNew, setIsAddingNew] = useState(false);
  const [newInchargeName, setNewInchargeName] = useState("");
  const [isInlineSaving, setIsInlineSaving] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const trimmedValue = (value || "").trim();
  const trimmedSaved = (savedValue ?? value ?? "").trim();

  // Separate Pre-Used (previously used across shifts) and Directory-only options (case-insensitive dedup)
  const { preUsedOptions, directoryOnlyOptions, hasCurrentInLists } = useMemo(() => {
    const inactiveSet = new Set<string>();
    const activeMasterList: string[] = [];
    const seenMaster = new Set<string>();

    for (const item of shiftIncharges) {
      const clean = (item.name || "").trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (item.isActive === false) {
        inactiveSet.add(key);
        continue;
      }
      if (!seenMaster.has(key)) {
        seenMaster.add(key);
        activeMasterList.push(clean);
      }
    }

    const preUsed: string[] = [];
    const seenAll = new Set<string>();

    for (const usedName of usedShiftIncharges) {
      const clean = (usedName || "").trim();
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

    const foundCurrent =
      trimmedValue.length === 0 || seenAll.has(trimmedValue.toLowerCase());

    return {
      preUsedOptions: preUsed,
      directoryOnlyOptions: dirOnly,
      hasCurrentInLists: foundCurrent,
    };
  }, [shiftIncharges, usedShiftIncharges, trimmedValue]);

  const isDirty = savedValue !== undefined && trimmedValue !== trimmedSaved;
  const isSavedAssigned = trimmedValue.length > 0 && !isDirty;
  const isUnassigned = trimmedValue.length === 0 && trimmedSaved.length === 0;
  const showRequiredMissing =
    isRequiredMissing && !isLoading && !isReadOnly && trimmedValue.length === 0;

  const shortShift = (selectedShift || "").split("(")[0].trim() || selectedShift;

  const handleSelectChange = (nextVal: string) => {
    if (isReadOnly) return;
    if (nextVal === "__ADD_NEW__") {
      setNewInchargeName("");
      setInlineError(null);
      setIsAddingNew(true);
      return;
    }
    onChange(nextVal);
    if (autoSaveOnSelectOrBlur && onSave) {
      void onSave(nextVal.trim());
    }
  };

  const handleTriggerSave = () => {
    if (isReadOnly || !onSave) return;
    if (trimmedValue !== value) {
      onChange(trimmedValue);
    }
    if (trimmedValue !== trimmedSaved || isDirty) {
      void onSave(trimmedValue);
    }
  };

  const handleClear = () => {
    if (isReadOnly) return;
    onChange("");
    if (autoSaveOnSelectOrBlur && onSave && trimmedSaved !== "") {
      void onSave("");
    }
  };

  const handleCreateIncharge = async () => {
    const cleanNew = newInchargeName.trim();
    if (!cleanNew || isInlineSaving) return;

    // If it already exists in options (case-insensitive), select & save it cleanly
    const existingMatch = [...preUsedOptions, ...directoryOnlyOptions].find(
      (opt) => opt.toLowerCase() === cleanNew.toLowerCase()
    );
    if (existingMatch) {
      setIsAddingNew(false);
      setNewInchargeName("");
      setInlineError(null);
      onChange(existingMatch);
      if (onSave) {
        await onSave(existingMatch);
      }
      return;
    }

    setIsInlineSaving(true);
    setInlineError(null);
    try {
      const res = await addShiftIncharge(cleanNew);
      const createdName = res.incharge?.name?.trim() || cleanNew;
      if (onRefreshMasterData) {
        await onRefreshMasterData();
      }
      onChange(createdName);
      setIsAddingNew(false);
      setNewInchargeName("");
      if (onSave) {
        await onSave(createdName);
      }
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : "Could not add Shift Incharge"
      );
    } finally {
      setIsInlineSaving(false);
    }
  };

  return (
    <div
      className={`border rounded-lg shadow-2xs flex flex-wrap items-center justify-between gap-2.5 transition-all ${
        highlightPulse
          ? "ring-2 ring-rose-500 ring-offset-1 bg-rose-50/80 border-rose-400 border-l-4 border-l-rose-500"
          : showRequiredMissing
          ? "bg-amber-50/70 border-amber-300 border-l-4 border-l-rose-500"
          : isUnassigned
          ? "bg-amber-50/75 border-amber-300 border-l-4 border-l-amber-500"
          : isDirty
          ? "bg-amber-50/50 border-emerald-300 border-l-4 border-l-amber-500"
          : "bg-emerald-50/50 border-emerald-200 border-l-4 border-l-emerald-600"
      } ${compact ? "px-3 py-1.5" : "px-3.5 py-2"} ${className}`}
    >
      {/* Left Label + Context Pill */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
          <UserCheck
            className={`w-4 h-4 shrink-0 ${
              showRequiredMissing
                ? "text-rose-600"
                : isUnassigned
                ? "text-amber-600"
                : "text-emerald-600"
            }`}
          />
          <span>Shift / Line Incharge</span>
        </div>
        <span className="px-2 py-0.5 rounded bg-white/90 border border-slate-200 text-[11px] font-mono font-semibold text-slate-800">
          {shortShift} · {selectedLine}
        </span>
        {showRequiredMissing && (
          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 text-rose-800 border border-amber-300">
            Required — Select Incharge to unlock entry
          </span>
        )}
      </div>

      {/* Right: Operator-style Dropdown (+ Inline Quick-Add) + Status */}
      <div className="flex items-center gap-1.5 flex-wrap flex-1 sm:flex-initial justify-end">
        {isAddingNew && !isReadOnly ? (
          <div className="flex items-center gap-1 flex-wrap">
            <input
              ref={inputRef as React.RefObject<HTMLInputElement | null>}
              type="text"
              inputMode="text"
              enterKeyHint="done"
              autoFocus
              disabled={isInlineSaving}
              placeholder="New Incharge / Unit Head..."
              value={newInchargeName}
              onChange={(e) => {
                setNewInchargeName(e.target.value);
                if (inlineError) setInlineError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleCreateIncharge();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setIsAddingNew(false);
                  setInlineError(null);
                }
              }}
              className="w-44 sm:w-52 min-h-[44px] md:min-h-0 px-2.5 py-1 text-base md:text-xs font-semibold text-slate-900 bg-white border border-blue-400 rounded-md focus:border-blue-600 focus:outline-none"
            />
            <button
              type="button"
              disabled={isInlineSaving || !newInchargeName.trim()}
              onClick={() => void handleCreateIncharge()}
              className="px-2.5 py-1 text-[11px] font-bold bg-blue-600 hover:bg-blue-700 disabled:bg-slate-400 text-white rounded-md transition-colors cursor-pointer"
            >
              {isInlineSaving ? "Adding..." : "Add"}
            </button>
            <button
              type="button"
              disabled={isInlineSaving}
              onClick={() => {
                setIsAddingNew(false);
                setInlineError(null);
              }}
              title="Cancel"
              className="p-1 text-slate-500 hover:text-slate-800 rounded hover:bg-slate-200/70 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
            {inlineError && (
              <span className="text-[11px] font-semibold text-rose-700 ml-1">
                {inlineError}
              </span>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-1 flex-1 sm:flex-initial min-w-[215px] sm:w-auto">
            <select
              ref={inputRef as React.RefObject<HTMLSelectElement | null>}
              disabled={isReadOnly}
              value={trimmedValue}
              onChange={(e) => handleSelectChange(e.target.value)}
              className={`flex-1 sm:w-64 min-h-[44px] md:min-h-0 px-2.5 py-1 text-base md:text-xs font-semibold rounded-md focus:bg-white focus:border-indigo-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500 border transition-all cursor-pointer ${
                highlightPulse
                  ? "bg-white border-rose-500 ring-2 ring-rose-500 text-slate-900"
                  : showRequiredMissing
                  ? "bg-white border-rose-400 ring-1 ring-amber-300 text-slate-700"
                  : isUnassigned && !isReadOnly
                  ? "bg-white border-amber-400 ring-1 ring-amber-200 text-slate-700"
                  : isDirty
                  ? "bg-white border-amber-400 text-slate-900"
                  : "bg-white border-emerald-400 text-slate-900"
              }`}
            >
              <option value="">-- Select Incharge --</option>
              {!hasCurrentInLists && trimmedValue && (
                <option value={trimmedValue}>{trimmedValue}</option>
              )}
              {preUsedOptions.length > 0 ? (
                <>
                  <optgroup label="Pre-Used Shift Incharges">
                    {preUsedOptions.map((name) => (
                      <option key={`pre-${name}`} value={name}>
                        {name}
                      </option>
                    ))}
                  </optgroup>
                  {directoryOnlyOptions.length > 0 && (
                    <optgroup label="All Shift / Line Incharges">
                      {directoryOnlyOptions.map((name) => (
                        <option key={`dir-${name}`} value={name}>
                          {name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </>
              ) : (
                directoryOnlyOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))
              )}
              {!isReadOnly && (
                <option value="__ADD_NEW__" className="font-semibold text-blue-600">
                  + Add New Incharge...
                </option>
              )}
            </select>

            {!isReadOnly && (
              <button
                type="button"
                onClick={() => {
                  setNewInchargeName("");
                  setInlineError(null);
                  setIsAddingNew(true);
                }}
                title="Add New Shift / Line Incharge"
                className="p-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 shrink-0 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}

            {!isReadOnly && trimmedValue && (
              <button
                type="button"
                onClick={handleClear}
                title="Clear Incharge"
                className="p-1 text-slate-400 hover:text-rose-600 rounded hover:bg-rose-50 transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Inline Save when modified */}
        {!isReadOnly && !isAddingNew && onSave && isDirty && (
          <button
            type="button"
            disabled={isSaving}
            onClick={handleTriggerSave}
            className="px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex items-center gap-1 shadow-2xs transition-colors cursor-pointer disabled:opacity-50"
            title="Save Shift / Line Incharge"
          >
            <Check className="w-3 h-3" />
            <span>{isSaving ? "Saving..." : "Save"}</span>
          </button>
        )}

        {/* Status Pill */}
        {isLoading ? (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
            Checking...
          </span>
        ) : isDirty ? (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
            Unsaved
          </span>
        ) : isSavedAssigned ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
            <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
            <span>Saved</span>
          </span>
        ) : trimmedValue.length > 0 ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
            <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
            <span>Entered</span>
          </span>
        ) : isUnassigned ? (
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
              showRequiredMissing
                ? "bg-rose-50 text-rose-700 border-rose-200"
                : "bg-amber-50 text-amber-700 border-amber-200"
            }`}
          >
            Unassigned
          </span>
        ) : null}
      </div>
    </div>
  );
};
