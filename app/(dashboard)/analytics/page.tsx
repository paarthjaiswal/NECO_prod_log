import { redirect } from "next/navigation";
import { ROUTES } from "@/lib/routes";

export default function AnalyticsIndexPage() {
  redirect(ROUTES.ANALYTICS_TAB("product"));
}
