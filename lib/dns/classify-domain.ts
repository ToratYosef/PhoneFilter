import { DomainBlockReason } from "@/generated/prisma/client";
import { normalizeDomain } from "@/lib/utils";

const requestableReasons = new Set<DomainBlockReason>([
  DomainBlockReason.USER_WEBSITE,
  DomainBlockReason.CATEGORY_SOCIAL,
  DomainBlockReason.CATEGORY_ADULT,
  DomainBlockReason.CATEGORY_GAMBLING,
  DomainBlockReason.ADMIN_DENYLIST,
]);

const socialAndVideoRoots = new Set([
  "discord.com",
  "facebook.com",
  "instagram.com",
  "reddit.com",
  "snapchat.com",
  "tiktok.com",
  "twitter.com",
  "x.com",
  "youtube.com",
]);

const adultTerms = [
  "adult",
  "porn",
  "xxx",
  "sex",
  "cams",
];

const gamblingTerms = [
  "bet",
  "casino",
  "gambling",
  "poker",
  "sportsbook",
  "wager",
];

const trackerTerms = [
  "adservice",
  "adsystem",
  "analytics",
  "app-measurement",
  "beacon",
  "clicktrack",
  "doubleclick",
  "googlesyndication",
  "googletagmanager",
  "measure",
  "metrics",
  "pixel",
  "telemetry",
  "tracking",
];

const telemetryTerms = [
  "crashlytics",
  "diagnostics",
  "events",
  "log-upload",
  "logs",
  "sentry",
  "stats",
  "telemetry",
];

const cdnTerms = [
  "akamai",
  "akamaihd",
  "assets",
  "cdn",
  "cloudflare",
  "cloudfront",
  "edgesuite",
  "fastly",
  "imgix",
  "static",
];

function rootDomain(domain: string) {
  const parts = domain.split(".").filter(Boolean);
  return parts.length <= 2 ? domain : parts.slice(-2).join(".");
}

function containsAny(value: string, terms: string[]) {
  return terms.some((term) => value.includes(term));
}

function reasonText(ruleReason?: string | null) {
  return String(ruleReason ?? "").toLowerCase();
}

export function isRequestableBlockReason(blockReason: DomainBlockReason) {
  return requestableReasons.has(blockReason);
}

export function classifyBlockedDomain(domain: string, ruleReason?: string | null) {
  const normalizedDomain = normalizeDomain(domain);
  const root = rootDomain(normalizedDomain);
  const reason = reasonText(ruleReason);

  let blockReason: DomainBlockReason = DomainBlockReason.USER_WEBSITE;
  let isUserFacing = true;

  if (!normalizedDomain || !normalizedDomain.includes(".")) {
    blockReason = DomainBlockReason.UNKNOWN;
    isUserFacing = false;
  } else if (reason.includes("malware") || reason.includes("safebrowsing")) {
    blockReason = DomainBlockReason.MALWARE;
    isUserFacing = false;
  } else if (reason.includes("phishing")) {
    blockReason = DomainBlockReason.PHISHING;
    isUserFacing = false;
  } else if (reason.includes("adult") || containsAny(normalizedDomain, adultTerms)) {
    blockReason = DomainBlockReason.CATEGORY_ADULT;
  } else if (
    reason.includes("gambling") ||
    containsAny(normalizedDomain, gamblingTerms)
  ) {
    blockReason = DomainBlockReason.CATEGORY_GAMBLING;
  } else if (socialAndVideoRoots.has(root)) {
    blockReason = DomainBlockReason.CATEGORY_SOCIAL;
  } else if (
    reason.includes("deny") ||
    reason.includes("blacklist") ||
    reason.includes("custom") ||
    reason.includes("user rule")
  ) {
    blockReason = DomainBlockReason.ADMIN_DENYLIST;
  } else if (containsAny(normalizedDomain, telemetryTerms)) {
    blockReason = DomainBlockReason.TELEMETRY;
    isUserFacing = false;
  } else if (containsAny(normalizedDomain, trackerTerms)) {
    blockReason = DomainBlockReason.ADS_TRACKERS;
    isUserFacing = false;
  } else if (containsAny(normalizedDomain, cdnTerms) && !socialAndVideoRoots.has(root)) {
    blockReason = DomainBlockReason.CDN;
    isUserFacing = false;
  }

  return {
    blockReason,
    domain: normalizedDomain,
    isRequestable: isRequestableBlockReason(blockReason),
    isUserFacing,
  };
}
