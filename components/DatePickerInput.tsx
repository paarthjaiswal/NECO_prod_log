"use client";

import React, { useRef } from "react";
import { Calendar } from "lucide-react";
import { formatDisplayDate } from "@/lib/dateFormat";

export interface DatePickerInputProps {
  value: string;
  onChange: (nextIsoDate: string) => void;
  onClick?: () => void;
  displayText?: string;
  disabled?: boolean;
  className?: string;
  textClassName?: string;
  iconClassName?: string;
  showIcon?: boolean;
  "aria-label"?: string;
  title?: string;
  min?: string;
  max?: string;
}

/**
 * Locale-safe date input that always renders `dd/mm/yyyy` visibly on screen
 * (immune to `en-US` browser `mm/dd/yyyy` formatting) while using a native
 * `<input type="date">` overlay for OS calendar selection and `YYYY-MM-DD` state.
 */
export const DatePickerInput: React.FC<DatePickerInputProps> = ({
  value,
  onChange,
  onClick,
  displayText,
  disabled = false,
  className = "",
  textClassName = "",
  iconClassName = "w-3.5 h-3.5 text-slate-400 shrink-0",
  showIcon = true,
  "aria-label": ariaLabel,
  title,
  min,
  max,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const openPicker = () => {
    onClick?.();
    if (disabled || !inputRef.current) return;
    try {
      const el = inputRef.current as HTMLInputElement & {
        showPicker?: () => void;
      };
      if (typeof el.showPicker === "function") {
        el.showPicker();
      } else {
        el.focus();
      }
    } catch {
      // Fallback gracefully on browsers where showPicker requires direct interaction
    }
  };

  const renderedText =
    displayText !== undefined
      ? displayText
      : value
        ? formatDisplayDate(value)
        : "dd/mm/yyyy";

  return (
    <div
      className={`relative inline-flex items-center justify-between gap-1.5 select-none ${
        disabled ? "opacity-60 cursor-not-allowed" : "cursor-pointer"
      } ${className}`}
      title={title || (value ? formatDisplayDate(value) : "dd/mm/yyyy")}
    >
      <div className="flex items-center gap-1.5 min-w-0 pointer-events-none">
        {showIcon && <Calendar className={iconClassName} />}
        <span className={`font-mono tabular-nums truncate ${textClassName}`}>
          {renderedText}
        </span>
      </div>
      <input
        ref={inputRef}
        type="date"
        value={value || ""}
        min={min}
        max={max}
        disabled={disabled}
        aria-label={ariaLabel || "Select date"}
        onClick={openPicker}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
      />
    </div>
  );
};

export default DatePickerInput;
