import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDate(value: Date | string | null | undefined) {
  if (!value) {
    return "Never";
  }

  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function compactId(value: string | null | undefined) {
  if (!value) {
    return "Not set";
  }

  return value.length > 14 ? `${value.slice(0, 8)}...${value.slice(-4)}` : value;
}

export function normalizeDomain(domain: string) {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];
}

export function requiredString(value: FormDataEntryValue | null, field: string) {
  const text = String(value ?? "").trim();

  if (!text) {
    throw new Error(`${field} is required.`);
  }

  return text;
}
