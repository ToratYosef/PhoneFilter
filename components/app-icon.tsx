import Image from "next/image";
import { ShieldCheck } from "lucide-react";

export function AppIcon({
  name,
  iconUrl,
}: {
  name: string;
  iconUrl?: string | null;
}) {
  if (iconUrl) {
    return (
      <Image
        src={iconUrl}
        alt=""
        width={56}
        height={56}
        className="h-14 w-14 rounded-lg object-cover shadow-sm"
      />
    );
  }

  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

  return (
    <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-gradient-to-br from-slate-900 via-sky-700 to-emerald-500 text-sm font-bold text-white shadow-soft">
      {initials || <ShieldCheck className="h-5 w-5" aria-hidden="true" />}
    </div>
  );
}
