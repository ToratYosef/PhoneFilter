import Link from "next/link";
import {
  LogOut,
  MonitorSmartphone,
  Users,
} from "lucide-react";
import { logoutAction } from "@/app/actions/auth";
import { Button, buttonVariants } from "@/components/ui/button";
import { Role } from "@/generated/prisma/client";
import { requireRole } from "@/lib/auth";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const adminLinks = [
  { href: "/admin/users", label: "Users", icon: Users },
  { href: "/admin/devices", label: "Devices", icon: MonitorSmartphone },
];

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const admin = await requireRole(Role.ADMIN);

  return (
    <div className="min-h-screen px-4 py-4 sm:px-6 lg:px-8">
      <header className="glass-shell sticky top-4 z-30 mx-auto flex max-w-7xl flex-col gap-3 rounded-lg px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
        <Link href="/admin/users" className="flex items-center gap-3 px-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-950 text-white">
            <MonitorSmartphone className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <p className="text-sm font-semibold text-slate-950">PhoneFilter</p>
            <p className="text-xs text-slate-500">
              Device-first admin · {admin.displayName}
            </p>
          </div>
        </Link>

        <nav className="flex gap-1 overflow-x-auto py-1">
          {adminLinks.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  buttonVariants({ variant: "ghost", size: "sm" }),
                  "shrink-0",
                )}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <form action={logoutAction}>
          <Button variant="secondary" size="sm" type="submit">
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Log out
          </Button>
        </form>
      </header>

      <main className="mx-auto max-w-7xl pb-14 pt-6">{children}</main>
    </div>
  );
}
