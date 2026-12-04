"use client";

import React, { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import AnalyticsPreview from "@/components/AnalyticsPreview";
import { useDashboardShell } from "@/components/DashboardShellContext";
import { normalizeAnalyticsTab, ROUTES } from "@/lib/routes";

export default function AnalyticsTabPage() {
  const params = useParams<{ tab: string }>();
  const router = useRouter();
  const rawTab = Array.isArray(params?.tab) ? params.tab[0] : params?.tab;
  const canonicalTab = normalizeAnalyticsTab(rawTab);

  useEffect(() => {
    if (rawTab && rawTab !== canonicalTab) {
      router.replace(ROUTES.ANALYTICS_TAB(canonicalTab));
    }
  }, [rawTab, canonicalTab, router]);

  const {
    displayRows,
    selectedDate,
    selectedShift,
    selectedLine,
    masterData,
    handleOpenMachinePage,
    handleOpenShiftSheet,
  } = useDashboardShell();

  return (
    <AnalyticsPreview
      rows={displayRows}
      selectedDate={selectedDate}
      selectedShift={selectedShift}
      selectedLine={selectedLine}
      masterData={masterData}
      activeTab={canonicalTab}
      onOpenMachine={handleOpenMachinePage}
      onOpenShiftSheet={handleOpenShiftSheet}
    />
  );
}
