"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  BeforeInstallPromptEvent,
  setDeferredInstallPrompt,
} from "@/lib/pwaInstall";
import { ROUTES } from "@/lib/routes";

export const PWA_MODE_SESSION_KEY = "neco_pwa_mode";

export function detectPwaModeClient(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const params = new URLSearchParams(window.location.search);
    const pwaParam = params.get("pwa");
    if (pwaParam === "0") {
      sessionStorage.removeItem(PWA_MODE_SESSION_KEY);
      return false;
    }
    if (pwaParam === "1") {
      sessionStorage.setItem(PWA_MODE_SESSION_KEY, "1");
      return true;
    }
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as { standalone?: boolean }).standalone === true;
    if (isStandalone) {
      sessionStorage.setItem(PWA_MODE_SESSION_KEY, "1");
      return true;
    }
    return sessionStorage.getItem(PWA_MODE_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

export function PwaRegistrar() {
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (typeof window === "undefined") return;

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .catch((err) => {
          console.warn("Service worker registration skipped:", err);
        });
    }

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredInstallPrompt(null);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  // Enforce PWA scope on standalone non-dashboard routes (/unit-head);
  // (dashboard) routes enforce role-based access in DashboardShellContext.
  useEffect(() => {
    if (!pathname) return;
    if (!detectPwaModeClient()) return;
    const isDisallowed =
      pathname.startsWith("/daily-sheet") ||
      pathname.startsWith("/unit-head");
    if (isDisallowed) {
      let target: string = ROUTES.MACHINES;
      try {
        if (localStorage.getItem("neco_pwa_department") === "quality") {
          target = ROUTES.QUALITY;
        }
      } catch {
        // ignore storage errors
      }
      router.replace(target);
    }
  }, [pathname, router]);

  return null;
}
