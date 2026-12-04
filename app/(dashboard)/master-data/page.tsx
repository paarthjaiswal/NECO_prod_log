import { redirect } from "next/navigation";
import { ROUTES } from "@/lib/routes";

export default function MasterDataIndexPage() {
  redirect(ROUTES.MASTER_DATA_TAB("machines"));
}
