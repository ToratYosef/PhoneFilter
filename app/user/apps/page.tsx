import { redirect } from "next/navigation";

export default function UserAppsPage() {
  redirect("/user?tab=apps");
}
