import React from "react";
import { getFactoryTimeContext } from "@/actions/shiftActions";
import { getSalesPlanSummary } from "@/actions/salesPlanActions";
import SalesPlanView from "@/components/SalesPlanView";

export const dynamic = "force-dynamic";

function isIsoDate(val?: string | string[] | null): val is string {
  return typeof val === "string" && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

export default async function AnalyticsSalesPlanPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolvedParams = searchParams ? await searchParams : {};
  const timeCtx = await getFactoryTimeContext();

  const [yStr, mStr] = timeCtx.activeDate.slice(0, 7).split("-");
  const y = Number(yStr) || new Date().getFullYear();
  const m = Number(mStr) || 1;
  const lastDay = String(new Date(y, m, 0).getDate()).padStart(2, "0");
  const defaultStart = `${y}-${String(m).padStart(2, "0")}-01`;
  const defaultEnd = `${y}-${String(m).padStart(2, "0")}-${lastDay}`;

  const rawFrom = resolvedParams.from;
  const rawTo = resolvedParams.to;
  const startDate = isIsoDate(rawFrom) ? rawFrom.trim() : defaultStart;
  const endDate = isIsoDate(rawTo)
    ? rawTo.trim()
    : isIsoDate(rawFrom)
    ? rawFrom.trim()
    : defaultEnd;

  const initialSummary = await getSalesPlanSummary(startDate, endDate);

  return (
    <SalesPlanView
      initialRows={initialSummary.rows}
      initialStartDate={initialSummary.startDate}
      initialEndDate={initialSummary.endDate}
      initialSchemaError={initialSummary.schemaError}
    />
  );
}
