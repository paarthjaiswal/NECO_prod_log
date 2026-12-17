"use client";

import React, {
  createContext,
  useContext,
  useState,
  useRef,
  useCallback,
  useMemo,
  useEffect,
  ReactNode,
} from "react";
import { CheckCircle2, AlertTriangle, RefreshCw, X } from "lucide-react";
import { TopRouteProgressBar } from "@/components/LoadingIndicators";

export interface FeedbackNotification {
  id: number;
  type: "success" | "error";
  title: string;
  detail?: string;
  canRefresh?: boolean;
}

export function classifyActionError(
  err: unknown,
  defaultTitle = "Action Failed"
): { title: string; detail: string; canRefresh: boolean; durationMs: number } {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const message = raw.trim() || "An unexpected error occurred.";
  const lower = message.toLowerCase();

  const isDeploySkew =
    lower.includes("failed to find server action") ||
    lower.includes("chunkloaderror") ||
    lower.includes("loading chunk") ||
    lower.includes("unexpected response was received from the server") ||
    (lower.includes("server action") && lower.includes("not found"));

  if (isDeploySkew) {
    return {
      title: "App Updated — Refresh Needed",
      detail: "App updated — tap Refresh to continue.",
      canRefresh: true,
      durationMs: 20000,
    };
  }

  const isOfflineOrNetwork =
    (typeof navigator !== "undefined" && navigator.onLine === false) ||
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("load failed") ||
    lower.includes("fetch failed") ||
    lower.includes("network request failed") ||
    lower.includes("econnreset");

  if (isOfflineOrNetwork) {
    return {
      title: "Connection Lost / Offline",
      detail: "Offline — your entries are kept on screen, retry when connected.",
      canRefresh: false,
      durationMs: 12000,
    };
  }

  return {
    title: defaultTitle,
    detail: message,
    canRefresh: false,
    durationMs: 7000,
  };
}

export interface RunWithFeedbackOptions {
  loadingMessage?: string;
  successTitle?: string;
  successDetail?: string;
  errorTitle?: string;
  rethrow?: boolean;
  taskKey?: string;
}

export interface FeedbackContextValue {
  pendingCount: number;
  isGlobalLoading: boolean;
  loadingMessage: string;
  startLoading: (message?: string, taskKey?: string) => string;
  stopLoading: (taskId?: string) => void;
  cancelLoadingKey: (taskKey: string) => void;
  setSourceLoading: (sourceKey: string, active: boolean) => void;
  notifySuccess: (title: string, detail?: string) => void;
  notifyError: (title: string, detail?: string) => void;
  clearNotification: () => void;
  notification: FeedbackNotification | null;
  runWithFeedback: <T>(
    task: () => Promise<T>,
    options?: RunWithFeedbackOptions
  ) => Promise<T | undefined>;
}

interface ActiveTask {
  message: string;
  timestamp: number;
  taskKey?: string;
}

const FeedbackContext = createContext<FeedbackContextValue | null>(null);

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [tasks, setTasks] = useState<Map<string, ActiveTask>>(() => new Map());
  const [loadingSources, setLoadingSources] = useState<Set<string>>(
    () => new Set()
  );
  const [notification, setNotification] = useState<FeedbackNotification | null>(
    null
  );

  const notificationIdRef = useRef(0);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTimer();
    };
  }, [clearTimer]);

  const startLoading = useCallback((message?: string, taskKey?: string): string => {
    const taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setTasks((prev) => {
      const next = new Map(prev);
      if (taskKey) {
        for (const [existingId, existingTask] of next.entries()) {
          if (existingTask.taskKey === taskKey) {
            next.delete(existingId);
          }
        }
      }
      next.set(taskId, {
        message: message || "Syncing with server...",
        timestamp: Date.now(),
        taskKey,
      });
      return next;
    });
    return taskId;
  }, []);

  const stopLoading = useCallback((taskId?: string) => {
    setTasks((prev) => {
      if (prev.size === 0) return prev;
      if (taskId && !prev.has(taskId)) return prev;
      const next = new Map(prev);
      if (taskId) {
        next.delete(taskId);
      } else {
        const firstKey = next.keys().next().value;
        if (firstKey) next.delete(firstKey);
      }
      return next;
    });
  }, []);

  const cancelLoadingKey = useCallback((taskKey: string) => {
    if (!taskKey) return;
    setTasks((prev) => {
      if (prev.size === 0) return prev;
      let removed = false;
      const next = new Map(prev);
      for (const [id, task] of next.entries()) {
        if (task.taskKey === taskKey) {
          next.delete(id);
          removed = true;
        }
      }
      return removed ? next : prev;
    });
  }, []);

  // Watchdog cleanup: clear stale tasks running longer than 20 seconds
  useEffect(() => {
    if (tasks.size === 0) return;
    const interval = setInterval(() => {
      const now = Date.now();
      setTasks((prev) => {
        let hasExpired = false;
        const next = new Map(prev);
        for (const [id, task] of next.entries()) {
          if (now - task.timestamp > 20_000) {
            next.delete(id);
            hasExpired = true;
          }
        }
        return hasExpired ? next : prev;
      });
    }, 2000);
    return () => clearInterval(interval);
  }, [tasks.size]);

  const setSourceLoading = useCallback((sourceKey: string, active: boolean) => {
    if (!sourceKey) return;
    setLoadingSources((prev) => {
      const has = prev.has(sourceKey);
      if (active === has) return prev;
      const next = new Set(prev);
      if (active) next.add(sourceKey);
      else next.delete(sourceKey);
      return next;
    });
  }, []);

  const clearNotification = useCallback(() => {
    clearTimer();
    setNotification(null);
  }, [clearTimer]);

  const notifySuccess = useCallback(
    (title: string, detail?: string) => {
      clearTimer();
      notificationIdRef.current += 1;
      const id = notificationIdRef.current;
      setNotification({ id, type: "success", title, detail });

      timerRef.current = setTimeout(() => {
        setNotification((curr) => (curr?.id === id ? null : curr));
      }, 3000);
    },
    [clearTimer]
  );

  const notifyError = useCallback(
    (title: string, detail?: string) => {
      clearTimer();
      notificationIdRef.current += 1;
      const id = notificationIdRef.current;
      const classified = classifyActionError(detail || title, title);
      const isSpecial =
        classified.canRefresh ||
        classified.detail.startsWith("Offline —");
      const finalTitle = isSpecial ? classified.title : title;
      const finalDetail = isSpecial ? classified.detail : detail;
      setNotification({
        id,
        type: "error",
        title: finalTitle,
        detail: finalDetail,
        canRefresh: classified.canRefresh,
      });

      timerRef.current = setTimeout(() => {
        setNotification((curr) => (curr?.id === id ? null : curr));
      }, isSpecial ? classified.durationMs : 7000);
    },
    [clearTimer]
  );

  const runWithFeedback = useCallback(
    async <T,>(
      task: () => Promise<T>,
      options?: RunWithFeedbackOptions
    ): Promise<T | undefined> => {
      const taskId = startLoading(options?.loadingMessage, options?.taskKey);
      try {
        const result = await task();
        if (options?.successTitle) {
          notifySuccess(options.successTitle, options.successDetail);
        }
        return result;
      } catch (err: unknown) {
        const classified = classifyActionError(
          err,
          options?.errorTitle || "Action Failed"
        );
        notifyError(classified.title, classified.detail);
        if (options?.rethrow) {
          throw err;
        }
        return undefined;
      } finally {
        stopLoading(taskId);
      }
    },
    [startLoading, stopLoading, notifySuccess, notifyError]
  );

  const currentLoadingMessage = useMemo(() => {
    if (tasks.size === 0) return "Syncing with server...";
    const lastTask = Array.from(tasks.values()).pop();
    return lastTask?.message || "Syncing with server...";
  }, [tasks]);

  const isGlobalLoading = tasks.size > 0 || loadingSources.size > 0;

  const contextValue = useMemo<FeedbackContextValue>(
    () => ({
      pendingCount: tasks.size + loadingSources.size,
      isGlobalLoading,
      loadingMessage: currentLoadingMessage,
      notification,
      startLoading,
      stopLoading,
      cancelLoadingKey,
      setSourceLoading,
      notifySuccess,
      notifyError,
      clearNotification,
      runWithFeedback,
    }),
    [
      tasks.size,
      loadingSources.size,
      isGlobalLoading,
      currentLoadingMessage,
      notification,
      startLoading,
      stopLoading,
      cancelLoadingKey,
      setSourceLoading,
      notifySuccess,
      notifyError,
      clearNotification,
      runWithFeedback,
    ]
  );

  return (
    <FeedbackContext.Provider value={contextValue}>
      <TopRouteProgressBar isGlobalLoading={isGlobalLoading} />

      {/* Floating Notification Banner (Success / Error) */}
      {notification && (
        <div
          role="alert"
          aria-live="assertive"
          className={`fixed top-16 left-1/2 -translate-x-1/2 z-[95] max-w-md w-max shadow-xl rounded-lg px-4 py-3 flex items-start gap-3 text-xs transition-all duration-200 ${
            notification.type === "success"
              ? "bg-emerald-950/95 text-emerald-100 border border-emerald-500 shadow-emerald-950/50"
              : "bg-rose-950/95 text-rose-100 border border-rose-500 shadow-rose-950/50"
          }`}
        >
          <div className="shrink-0 mt-0.5">
            {notification.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-400" />
            )}
          </div>
          <div className="flex-1 pr-2">
            <div className="font-bold leading-snug">{notification.title}</div>
            {notification.detail && (
              <div
                className={`text-[11px] mt-0.5 leading-normal ${
                  notification.type === "success"
                    ? "text-emerald-200/90"
                    : "text-rose-200/90"
                }`}
              >
                {notification.detail}
              </div>
            )}
            {notification.canRefresh && (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-white text-rose-950 font-bold text-[11px] hover:bg-rose-100 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Refresh Now
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={clearNotification}
            aria-label="Dismiss notification"
            className="shrink-0 p-1 rounded hover:bg-white/10 transition-colors text-white/70 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {children}
    </FeedbackContext.Provider>
  );
}

export function useFeedback(): FeedbackContextValue {
  const context = useContext(FeedbackContext);
  if (!context) {
    throw new Error("useFeedback must be used within a FeedbackProvider");
  }
  return context;
}
