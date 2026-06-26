import Link from "next/link";
import { cn } from "@/lib/utils";

export function NavLink({
  href,
  active,
  children,
}: {
  href: string;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className={cn(
        "inline-flex h-10 items-center gap-2 rounded-md px-3 text-sm font-medium transition focus-ring",
        active
          ? "bg-slate-950 text-white shadow-soft"
          : "text-slate-700 hover:bg-white/62",
      )}
    >
      {children}
    </Link>
  );
}
