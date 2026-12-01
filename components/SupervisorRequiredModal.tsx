"use client";

import React, { useEffect } from "react";
import { AlertTriangle, UserCheck, X } from "lucide-react";

export interface SupervisorRequiredModalProps {
  isOpen: boolean;
  logDate: string;
  shift: string;
  line: string;
  attemptedAction?: string;
  onClose: () => void;
  onFocusSupervisor: () => void;
}

export const SupervisorRequiredModal: React.FC<SupervisorRequiredModalProps> = ({
  isOpen,
  logDate,
  shift,
  line,
  attemptedAction,
  onClose,
  onFocusSupervisor,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const shortShift = (shift || "").split("(")[0].trim() || shift;
  const actionText = attemptedAction?.trim() || "enter or save shift details";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="supervisor-required-title"
      onClick={onClose}
    >
      <div
        className="max-w-md w-full bg-white rounded-xl shadow-xl border border-rose-200 p-5 space-y-4 animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-full bg-rose-100 border border-rose-200 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5 text-rose-600" />
            </div>
            <div className="min-w-0">
              <h3
                id="supervisor-required-title"
                className="text-sm font-bold text-slate-900 leading-snug"
              >
                Supervisor Details Not Entered
              </h3>
              <p className="text-[11px] font-mono font-semibold text-rose-700 mt-0.5">
                {shortShift} · {line} ({logDate})
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1 text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-3 space-y-1.5 text-xs text-slate-700 leading-relaxed">
          <p>
            You have not entered the Shift / Line Supervisor details for{" "}
            <strong className="text-slate-900">
              {shortShift} · {line}
            </strong>{" "}
            ({logDate}).
          </p>
          <p>
            Please enter the supervisor name first before you can{" "}
            <strong className="text-rose-800">{actionText}</strong>.
          </p>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => {
              onClose();
              onFocusSupervisor();
            }}
            className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <UserCheck className="w-3.5 h-3.5 shrink-0" />
            <span>Enter Supervisor Details</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default SupervisorRequiredModal;
