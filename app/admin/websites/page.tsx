import { redirect } from "next/navigation";

export default async function AdminWebsitesPage() {
  redirect("/admin/devices");
}
