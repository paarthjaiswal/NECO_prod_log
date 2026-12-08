import React from "react";
import { getFactoryTimeContext, getMasterData } from "@/actions/shiftActions";
import {
  getQcReferenceLists,
  getQualityBatchesForRange,
} from "@/actions/qualityActions";
import { getFallbackFactoryTimeContext } from "@/utils/factoryTime";
import {
  MasterDataState,
  QcBatchViewModel,
  QcDefectReason,
  QcInspector,
} from "@/types";
import QualityDashboardClient from "@/components/QualityDashboardClient";

export const dynamic = "force-dynamic";

function shiftIsoDate(iso: string, deltaDays: number): string {
  const parts = iso.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return iso;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
  return d.toISOString().slice(0, 10);
}

export default async function QualityPage() {
  let masterData: MasterDataState = {
    machines: [],
    operators: [],
    items: [],
  };
  let initialDate = "";
  let initialFromDate = "";
  let initialToDate = "";
  let initialBatches: QcBatchViewModel[] = [];
  let initialInspectors: QcInspector[] = [];
  let initialDefectReasons: QcDefectReason[] = [];

  try {
    const [timeContext, fetchedMaster] = await Promise.all([
      getFactoryTimeContext(),
      getMasterData(),
    ]);
    initialDate = timeContext.activeDate;
    initialFromDate = shiftIsoDate(initialDate, -6);
    initialToDate = initialDate;

    if (fetchedMaster) {
      masterData = fetchedMaster;
    }

    const [batches, refLists] = await Promise.all([
      getQualityBatchesForRange(initialFromDate, initialToDate),
      getQcReferenceLists(),
    ]);
    initialBatches = batches;
    initialInspectors = refLists.inspectors;
    initialDefectReasons = refLists.defectReasons;
  } catch (err) {
    console.error("Failed loading initial Quality page:", err);
    const fallback = getFallbackFactoryTimeContext();
    initialDate = fallback.activeDate;
    initialFromDate = shiftIsoDate(initialDate, -6);
    initialToDate = initialDate;
  }

  return (
    <QualityDashboardClient
      initialBatches={initialBatches}
      initialInspectors={initialInspectors}
      initialDefectReasons={initialDefectReasons}
      masterData={masterData}
      initialDate={initialDate}
      initialFromDate={initialFromDate}
      initialToDate={initialToDate}
    />
  );
}
