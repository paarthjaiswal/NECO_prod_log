"use client";

import React, { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import MasterDataSettings from "@/components/MasterDataSettings";
import { useDashboardShell } from "@/components/DashboardShellContext";
import { normalizeMasterDataSection, ROUTES } from "@/lib/routes";

export default function MasterDataSectionPage() {
  const params = useParams<{ section: string }>();
  const router = useRouter();
  const rawSection = Array.isArray(params?.section)
    ? params.section[0]
    : params?.section;
  const canonicalSection = normalizeMasterDataSection(rawSection);

  useEffect(() => {
    if (rawSection && rawSection !== canonicalSection) {
      router.replace(ROUTES.MASTER_DATA_TAB(canonicalSection));
    }
  }, [rawSection, canonicalSection, router]);

  const {
    masterData,
    handleRefreshMasterData,
    handleResetDemo,
    isAdmin,
    isShiftLocked,
    handleOpenMachinePage,
    handleRenameOperator,
    handleRenameItem,
  } = useDashboardShell();

  return (
    <MasterDataSettings
      masterData={masterData}
      activeSection={canonicalSection}
      onRefreshMasterData={handleRefreshMasterData}
      onResetAllDemoData={handleResetDemo}
      isAdmin={isAdmin}
      isReadOnly={isShiftLocked}
      onOpenMachine={handleOpenMachinePage}
      onRenameOperator={handleRenameOperator}
      onRenameItem={handleRenameItem}
    />
  );
}
