import { redirect } from "next/navigation";

export default async function AdminAppsPage() {
  redirect("/admin/devices");
}
