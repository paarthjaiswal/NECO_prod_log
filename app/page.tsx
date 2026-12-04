import { redirect } from "next/navigation";
import { ROUTES, withShiftParams } from "@/lib/routes";

interface RootPageProps {
  searchParams?: Promise<{
    tab?: string;
    date?: string;
    shift?: string;
    line?: string;
    machineId?: string;
  }>;
}

export default async function RootPage({ searchParams }: RootPageProps) {
  const resolvedParams = (await searchParams) ?? {};
  const qTab = (resolvedParams.tab || "").trim().toLowerCase();
  const qDate = (resolvedParams.date || "").trim() || undefined;
  const qShift = (resolvedParams.shift || "").trim() || undefined;
  const qLine = (resolvedParams.line || "").trim() || undefined;
  const qMachineId = (resolvedParams.machineId || "").trim() || undefined;

  if (qTab === "analytics") {
    redirect(ROUTES.ANALYTICS_TAB("product"));
  }
  if (qTab === "settings") {
    redirect(ROUTES.MASTER_DATA_TAB("machines"));
  }
  if (qTab === "kiosk") {
    if (qMachineId) {
      redirect(
        withShiftParams(ROUTES.MACHINE_DETAIL(qMachineId), {
          date: qDate,
          shift: qShift,
          line: qLine,
        })
      );
    }
    redirect(
      withShiftParams(ROUTES.MACHINES, {
        date: qDate,
        shift: qShift,
        line: qLine,
      })
    );
  }

  redirect(
    withShiftParams(ROUTES.DAILY_SHEET, {
      date: qDate,
      shift: qShift,
      line: qLine,
    })
  );
}
