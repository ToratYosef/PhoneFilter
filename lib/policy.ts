import {
  DefaultPolicy,
  PolicyStatus,
  RequestStatus,
  type App,
  type Website,
} from "@/generated/prisma/client";
import { cn } from "@/lib/utils";

export function defaultToPolicyStatus(defaultPolicy: DefaultPolicy) {
  return defaultPolicy === DefaultPolicy.ALLOWED
    ? PolicyStatus.ALLOWED
    : PolicyStatus.BLOCKED;
}

export function policyLabel(status: PolicyStatus | RequestStatus | DefaultPolicy) {
  return status
    .toLowerCase()
    .split("_")
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(" ");
}

export function policyBadgeClass(status: PolicyStatus | RequestStatus | DefaultPolicy) {
  const value = String(status);

  return cn(
    "border",
    value === PolicyStatus.ALLOWED ||
      value === RequestStatus.APPROVED ||
      value === DefaultPolicy.ALLOWED
      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
      : "",
    value === PolicyStatus.BLOCKED || value === DefaultPolicy.BLOCKED
      ? "border-slate-200 bg-slate-100 text-slate-700"
      : "",
    value === PolicyStatus.PENDING ||
      value === PolicyStatus.REQUESTED ||
      value === RequestStatus.PENDING
      ? "border-amber-200 bg-amber-50 text-amber-800"
      : "",
    value === PolicyStatus.DENIED || value === RequestStatus.DENIED
      ? "border-rose-200 bg-rose-50 text-rose-700"
      : "",
    value === RequestStatus.CANCELLED
      ? "border-zinc-200 bg-zinc-50 text-zinc-500"
      : "",
  );
}

export function displayTarget(item: {
  app?: Pick<App, "name" | "bundleId"> | null;
  website?: Pick<Website, "domain"> | null;
}) {
  if (item.app) {
    return item.app.name;
  }

  if (item.website) {
    return item.website.domain;
  }

  return "Unknown item";
}
