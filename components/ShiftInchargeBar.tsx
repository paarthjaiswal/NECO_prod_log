"use client";
import React, { useId, useMemo } from "react";
import { Check, CheckCircle2, UserCheck, X } from "lucide-react";
import { ShiftIncharge, ShiftType } from "@/types";

export interface ShiftInchargeBarProps {
  shiftIncharges?: ShiftIncharge[];
  value: string;
  savedValue?: string;
  onChange: (name: string) => void;
  onSave?: (nameToSave: string) => Promise<void> | void;
  selectedShift: ShiftType;
  selectedLine: string;
  isReadOnly?: boolean;
  isSaving?: boolean;
  autoSaveOnSelectOrBlur?: boolean;
  compact?: boolean;
  className?: string;
}

export const ShiftInchargeBar: React.FC<ShiftInchargeBarProps> = ({
  shiftIncharges = [],
  value,
  savedValue,
  onChange,
  onSave,
  selectedShift,
  selectedLine,
  isReadOnly = false,
  isSaving = false,
  autoSaveOnSelectOrBlur = false,
  compact = false,
  className = "",
}) => {
  const reactId = useId();
  const datalistId = `shift-incharge-options-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const activeOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of shiftIncharges) {
      if (item.isActive === false) continue;
      const clean = (item.name || "").trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        list.push(clean);
      }
    }
    return list;
  }, [shiftIncharges]);

  const trimmedValue = (value || "").trim();
  const trimmedSaved = (savedValue ?? value ?? "").trim();
  const isDirty = savedValue !== undefined && trimmedValue !== trimmedSaved;
  const isSavedAssigned = trimmedValue.length > 0 && !isDirty;
  const isUnassigned = trimmedValue.length === 0 && trimmedSaved.length === 0;

  const shortShift = (selectedShift || "").split("(")[0].trim() || selectedShift;

  const handleInputChange = (nextVal: string) => {
    onChange(nextVal);
    if (!autoSaveOnSelectOrBlur || isReadOnly || !onSave) return;

    const cleanNext = nextVal.trim();
    if (!cleanNext) return;
    const matchedMaster = activeOptions.find(
      (opt) => opt.toLowerCase() === cleanNext.toLowerCase()
    );
    if (matchedMaster && cleanNext !== trimmedSaved) {
      if (matchedMaster !== nextVal) {
        onChange(matchedMaster);
      }
      void onSave(matchedMaster);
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

  return (
    <div
      className={`border rounded-lg shadow-2xs flex flex-wrap items-center justify-between gap-2.5 transition-colors ${
        isUnassigned
          ? "bg-amber-50/75 border-amber-300 border-l-4 border-l-amber-500"
          : isDirty
          ? "bg-amber-50/50 border-indigo-300 border-l-4 border-l-amber-500"
          : "bg-indigo-50/40 border-indigo-200 border-l-4 border-l-indigo-500"
      } ${compact ? "px-3 py-1.5" : "px-3.5 py-2"} ${className}`}
    >
      {/* Left Label + Context Pill */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-950">
          <UserCheck
            className={`w-4 h-4 shrink-0 ${
              isUnassigned ? "text-amber-600" : "text-indigo-600"
            }`}
          />
          <span>Shift / Line Incharge</span>
        </div>
        <span className="px-2 py-0.5 rounded bg-white/90 border border-indigo-200 text-[11px] font-mono font-semibold text-indigo-900">
          {shortShift} · {selectedLine}
        </span>
      </div>

      {/* Center Input + Datalist + Status/Save */}
      <div className="flex items-center gap-2 flex-wrap flex-1 sm:flex-initial justify-end">
        <div className="relative flex-1 sm:flex-initial min-w-[210px] sm:w-64">
          <input
            type="text"
            list={datalistId}
            disabled={isReadOnly}
            value={value}
            onChange={(e) => handleInputChange(e.target.value)}
            onBlur={() => {
              if (autoSaveOnSelectOrBlur && isDirty && onSave && !isReadOnly) {
                void onSave(trimmedValue);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && onSave && !isReadOnly) {
                e.preventDefault();
                handleTriggerSave();
              }
            }}
            placeholder="Select or type Incharge / Unit Head..."
            className={`w-full pl-2.5 pr-7 py-1 text-xs font-semibold text-slate-900 rounded-md focus:bg-white focus:border-indigo-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500 border ${
              isUnassigned && !isReadOnly
                ? "bg-white border-amber-400 ring-1 ring-amber-200"
                : isDirty
                ? "bg-white border-amber-400"
                : "bg-white border-indigo-300"
            }`}
          />
          {!isReadOnly && value && (
            <button
              type="button"
              onClick={handleClear}
              title="Clear Incharge"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-rose-600 rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <datalist id={datalistId}>
            {activeOptions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>

        {/* Inline Save when modified */}
        {!isReadOnly && onSave && isDirty && (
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
        {isDirty ? (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
            Unsaved
          </span>
        ) : isSavedAssigned ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
            <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
            <span>Saved</span>
          </span>
        ) : isUnassigned ? (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
            Unassigned
          </span>
        ) : null}
      </div>
    </div>
  );
};
