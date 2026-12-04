import React from "react";
import { getFactoryTimeContext, getMasterData } from "@/actions/shiftActions";
import { getQualityBatchesForRange } from "@/actions/qualityActions";
import { getFallbackFactoryTimeContext } from "@/utils/factoryTime";
import { MasterDataState, QcBatchViewModel } from "@/types";
import QualityDashboardClient from "@/components/QualityDashboardClient";

export const dynamic = "force-dynamic";

export default async function QualityPage() {
  let masterData: MasterDataState = {
    machines: [],
    operators: [],
    items: [],
  };
  let initialDate = "";
  let initialBatches: QcBatchViewModel[] = [];

  try {
    const [timeContext, fetchedMaster] = await Promise.all([
      getFactoryTimeContext(),
      getMasterData(),
    ]);
    initialDate = timeContext.activeDate;
    if (fetchedMaster) {
      masterData = fetchedMaster;
    }
    initialBatches = await getQualityBatchesForRange(initialDate, initialDate);
  } catch (err) {
    console.error("Failed loading initial Quality page:", err);
    const fallback = getFallbackFactoryTimeContext();
    initialDate = fallback.activeDate;
  }

  return (
    <QualityDashboardClient
      initialBatches={initialBatches}
      masterData={masterData}
      initialDate={initialDate}
    />
  );
}
