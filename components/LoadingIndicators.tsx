"use client";

import React, { Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

export interface SpinnerProps {
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}

const SPINNER_SIZE_CLASS: Record<NonNullable<SpinnerProps["size"]>, string> = {
  xs: "w-3 h-3",
  sm: "w-4 h-4",
  md: "w-5 h-5",
  lg: "w-8 h-8",
};

export const Spinner: React.FC<SpinnerProps> = ({
  size = "sm",
  className = "",
}) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    className={`animate-spin shrink-0 ${SPINNER_SIZE_CLASS[size]} ${className}`}
  >
    <circle
      cx="12"
      cy="12"
      r="10"
      stroke="currentColor"
      strokeWidth="3"
      className="opacity-25"
    />
    <path
      fill="currentColor"
      className="opacity-90"
      d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z"
    />
  </svg>
);

export function triggerRouteProgressStart(targetHref?: string) {
  if (typeof window === "undefined") return;
  if (targetHref) {
    try {
      const dest = new URL(targetHref, window.location.origin);
      const nextKey = `${dest.pathname}${dest.search}`;
      const curKey = `${window.location.pathname}${window.location.search}`;
      if (nextKey === curKey) return;
    } catch {
      // ignore invalid URL
    }
  }
  window.dispatchEvent(new Event("neco:route-start"));
}

function TopRouteProgressBarInner({
  isGlobalLoading = false,
}: {
  isGlobalLoading?: boolean;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const routeKey = `${pathname || ""}?${searchParams?.toString() || ""}`;

  const [isRoutePending, setIsRoutePending] = useState(false);
  const [visible, setVisible] = useState(false);
  const [progress, setProgress] = useState(0);

  const tickIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const routeSafetyRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRouteKeyRef = useRef(routeKey);

  const isBarActive = Boolean(isGlobalLoading) || isRoutePending;

  const clearTickAndHideTimers = () => {
    if (tickIntervalRef.current) {
      clearInterval(tickIntervalRef.current);
      tickIntervalRef.current = null;
    }
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  // Clear route pending key once Next.js commits the route
  useEffect(() => {
    if (activeRouteKeyRef.current === routeKey) return;
    activeRouteKeyRef.current = routeKey;
    if (routeSafetyRef.current) {
      clearTimeout(routeSafetyRef.current);
      routeSafetyRef.current = null;
    }
    setIsRoutePending(false);
  }, [routeKey]);

  // Intercept internal <Link> clicks and programmatic route navigations
  useEffect(() => {
    if (typeof window === "undefined") return;

    const startRoute = () => {
      if (routeSafetyRef.current) {
        clearTimeout(routeSafetyRef.current);
      }
      setIsRoutePending(true);
      // Safety fallback only for route pending in case navigation is aborted
      routeSafetyRef.current = setTimeout(() => {
        setIsRoutePending(false);
        routeSafetyRef.current = null;
      }, 6000);
    };

    const handleDocClick = (ev: MouseEvent) => {
      if (
        ev.defaultPrevented ||
        ev.button !== 0 ||
        ev.metaKey ||
        ev.ctrlKey ||
        ev.shiftKey ||
        ev.altKey
      ) {
        return;
      }
      const target = ev.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download")) return;

      const rawHref = anchor.getAttribute("href") || "";
      if (
        !rawHref ||
        rawHref.startsWith("#") ||
        rawHref.startsWith("mailto:") ||
        rawHref.startsWith("tel:")
      ) {
        return;
      }

      try {
        const dest = new URL(anchor.href, window.location.origin);
        if (dest.origin !== window.location.origin) return;
        const nextKey = `${dest.pathname}${dest.search}`;
        const curKey = `${window.location.pathname}${window.location.search}`;
        if (nextKey === curKey) return;
        startRoute();
      } catch {
        // ignore invalid href
      }
    };

    document.addEventListener("click", handleDocClick, true);
    window.addEventListener("neco:route-start", startRoute);
    return () => {
      document.removeEventListener("click", handleDocClick, true);
      window.removeEventListener("neco:route-start", startRoute);
      if (routeSafetyRef.current) {
        clearTimeout(routeSafetyRef.current);
        routeSafetyRef.current = null;
      }
    };
  }, []);

  // Drive one continuous smooth top bar animation from active route + data sources
  useEffect(() => {
    if (isBarActive) {
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      setVisible(true);
      setProgress((prev) => (prev > 15 && prev < 92 ? prev : 22));
      if (!tickIntervalRef.current) {
        tickIntervalRef.current = setInterval(() => {
          setProgress((prev) => {
            if (prev >= 92) return 92;
            const step = prev < 50 ? 12 : prev < 75 ? 6 : 2.5;
            return Math.min(92, Number((prev + step).toFixed(1)));
          });
        }, 180);
      }
    } else if (visible) {
      if (tickIntervalRef.current) {
        clearInterval(tickIntervalRef.current);
        tickIntervalRef.current = null;
      }
      setProgress(100);
      hideTimerRef.current = setTimeout(() => {
        setVisible(false);
        setProgress(0);
        hideTimerRef.current = null;
      }, 220);
    }
  }, [isBarActive, visible]);

  useEffect(() => {
    return () => clearTickAndHideTimers();
  }, []);

  if (!visible) return null;

  return (
    <div
      role="progressbar"
      aria-label="Loading"
      className="fixed top-0 left-0 right-0 z-[100] h-[3.5px] bg-slate-900/15 pointer-events-none"
    >
      <div
        className="h-full bg-gradient-to-r from-blue-500 via-sky-400 to-teal-400 shadow-[0_0_8px_rgba(56,189,248,0.65)] transition-all duration-200 ease-out"
        style={{ width: `${progress}%` }}
      />
    </div>
  );
}

export const TopRouteProgressBar: React.FC<{ isGlobalLoading?: boolean }> = ({
  isGlobalLoading = false,
}) => (
  <Suspense fallback={null}>
    <TopRouteProgressBarInner isGlobalLoading={isGlobalLoading} />
  </Suspense>
);
