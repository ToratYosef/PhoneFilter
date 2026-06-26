import { CategoryEnforcementMode } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export const CATEGORY_RULE_CHUNK_SIZE = 10000;
export const CATEGORY_CHUNK_FILTER_PREFIX = "PhoneFilter Category Chunk:";

function escapeClient(value: string) {
  return value.replace(/'/g, "\\'");
}

function publicBaseUrl() {
  const rawUrl = process.env.PHONEFILTER_PUBLIC_URL?.trim();

  if (!rawUrl) {
    throw new Error("PHONEFILTER_PUBLIC_URL is required for AdGuard category chunks.");
  }

  return rawUrl;
}

export function categoryChunkUrl(policyId: string, chunkNumber: number) {
  return new URL(
    `/api/adguard/category-rules/${policyId}/${chunkNumber}.txt`,
    publicBaseUrl(),
  ).toString();
}

export function categoryChunkFilterName(input: {
  categoryName: string;
  chunkNumber: number;
  deviceCode: string;
  policyId: string;
}) {
  return `${CATEGORY_CHUNK_FILTER_PREFIX} policy=${input.policyId} device=${input.deviceCode} category=${input.categoryName} part=${input.chunkNumber}`;
}

export function categoryChunkFilterPolicyId(name: string | null | undefined) {
  if (!name?.startsWith(CATEGORY_CHUNK_FILTER_PREFIX)) {
    return null;
  }

  return name.match(/\bpolicy=([^\s]+)/)?.[1] ?? null;
}

export async function cachedDomainsForCategory(
  categoryName: string,
  sourceUrls?: string[],
) {
  if (sourceUrls && sourceUrls.length === 0) {
    return [];
  }

  const rows = await prisma.categoryDomainCache.findMany({
    where: {
      categoryName,
      ...(sourceUrls ? { sourceUrl: { in: sourceUrls } } : {}),
    },
    orderBy: { domain: "asc" },
    select: { domain: true },
  });

  return [...new Set(rows.map((row) => row.domain))];
}

export async function enabledCategorySourceUrls(categoryName: string) {
  const sources = await prisma.categoryBlocklistSource.findMany({
    where: {
      categoryName,
      enabled: true,
    },
    orderBy: { url: "asc" },
    select: { url: true },
  });

  return sources.map((source) => source.url);
}

export function categoryRuleLine(domain: string, clientName: string) {
  return `||${domain}^$client='${escapeClient(clientName)}'`;
}

export async function getCategoryRuleChunk(policyId: string, chunkNumber: number) {
  if (!Number.isInteger(chunkNumber) || chunkNumber < 1) {
    throw new Error("Chunk number must be a positive integer.");
  }

  const policy = await prisma.deviceCategoryPolicy.findUnique({
    where: { id: policyId },
    include: {
      category: {
        select: { name: true },
      },
      device: {
        select: {
          adguardClientName: true,
          deviceCode: true,
        },
      },
    },
  });

  if (
    !policy ||
    !policy.enabled ||
    policy.enforcementMode !== CategoryEnforcementMode.PER_CLIENT_RULES ||
    !policy.device.adguardClientName
  ) {
    return "";
  }

  const sourceUrls = await enabledCategorySourceUrls(policy.category.name);
  const domains = await cachedDomainsForCategory(policy.category.name, sourceUrls);
  const startIndex = (chunkNumber - 1) * CATEGORY_RULE_CHUNK_SIZE;
  const chunkDomains = domains.slice(startIndex, startIndex + CATEGORY_RULE_CHUNK_SIZE);

  if (chunkDomains.length === 0) {
    return "";
  }

  const lines = [
    `! PhoneFilter category chunk start policy=${policy.id} device=${policy.device.deviceCode} category=${policy.category.name} client=${policy.device.adguardClientName} part=${chunkNumber} size=${chunkDomains.length} total=${domains.length}`,
  ];

  for (const domain of chunkDomains) {
    lines.push(categoryRuleLine(domain, policy.device.adguardClientName ?? ""));
  }

  lines.push(
    `! PhoneFilter category chunk end policy=${policy.id} device=${policy.device.deviceCode} category=${policy.category.name} part=${chunkNumber}`,
    "",
  );

  return lines.join("\n");
}
