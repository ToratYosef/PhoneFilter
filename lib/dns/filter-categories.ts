import { Prisma } from "@/generated/prisma/client";
import { APP_DOMAIN_MAP } from "@/lib/dns/app-domain-map";
import { prisma } from "@/lib/prisma";
import { normalizeDomain } from "@/lib/utils";
import { createHash } from "node:crypto";

export type FilterCategoryDefinition = {
  appNames?: string[];
  approxDomainCount: number;
  autoEnabled?: boolean;
  description: string;
  emoji: string;
  key: string;
  name: string;
  promptUser?: boolean;
  sources: string[];
};

export const FILTER_CATEGORIES: FilterCategoryDefinition[] = [
  {
    approxDomainCount: 430000,
    description: "Adult websites and pornographic content.",
    emoji: "🔞",
    key: "porn",
    name: "Porn",
    promptUser: true,
    sources: [
      "https://nsfw.oisd.nl/",
      "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/nsfw.txt",
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/porn.txt",
      "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/porn/hosts",
    ],
  },
  {
    approxDomainCount: 15000,
    description: "Gambling websites, betting platforms, and casino content.",
    emoji: "🎰",
    key: "gambling",
    name: "Gambling",
    promptUser: true,
    sources: [
      "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/gambling.txt",
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/gambling.txt",
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/alt-version/gambling-nl.txt",
    ],
  },
  {
    approxDomainCount: 20000,
    description: "Piracy, unauthorized streaming, and illegal download domains.",
    autoEnabled: true,
    emoji: "🏴‍☠️",
    key: "piracy",
    name: "Piracy",
    sources: [
      "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/anti.piracy.txt",
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/piracy.txt",
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/alt-version/piracy-nl.txt",
    ],
  },
  {
    approxDomainCount: 250000,
    description: "Malware, suspicious infrastructure, and known threat domains.",
    emoji: "🦠",
    key: "malware",
    name: "Malware / Threats",
    promptUser: true,
    sources: [
      "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/pro.txt",
      "https://malware-filter.gitlab.io/malware-filter/phishing-filter-ag.txt",
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/malware.txt",
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/phishing.txt",
    ],
  },
  {
    approxDomainCount: 150000,
    description: "Phishing and credential theft domains.",
    emoji: "🎣",
    key: "phishing",
    name: "Phishing",
    promptUser: true,
    sources: [
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/phishing.txt",
      "https://malware-filter.gitlab.io/malware-filter/phishing-filter-ag.txt",
      "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/pro.txt",
    ],
  },
  {
    approxDomainCount: 80000,
    autoEnabled: true,
    description: "VPN, proxy, encrypted DNS, and DNS bypass services.",
    emoji: "🔐",
    key: "dns_bypass",
    name: "VPN / DNS Bypass / DoH",
    sources: [
      "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/doh.txt",
    ],
  },
  {
    approxDomainCount: 12000,
    description: "Cryptocurrency exchanges, wallets, miners, and crypto content.",
    emoji: "🪙",
    key: "crypto",
    name: "Crypto",
    promptUser: true,
    sources: [
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/crypto.txt",
    ],
  },
  {
    approxDomainCount: 40000,
    autoEnabled: true,
    description: "Scam, fraud, and deceptive web properties.",
    emoji: "💬",
    key: "scam_fraud",
    name: "Scam / Fraud",
    sources: [
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/scam.txt",
      "https://raw.githubusercontent.com/blocklistproject/Lists/master/fraud.txt",
    ],
  },
  {
    approxDomainCount: 100000,
    description: "Advertising, tracking, and nuisance domains.",
    emoji: "📢",
    key: "ads",
    name: "Ads",
    promptUser: true,
    sources: [
      "https://adguardteam.github.io/HostlistsRegistry/assets/filter_1.txt",
      "https://adguardteam.github.io/HostlistsRegistry/assets/filter_2.txt",
      "https://adguardteam.github.io/HostlistsRegistry/assets/filter_11.txt",
    ],
  },
];

export const REQUIRED_CATEGORY_KEYS = FILTER_CATEGORIES
  .filter((category) => category.autoEnabled)
  .map((category) => category.key);

export const OPTIONAL_SETUP_CATEGORIES = FILTER_CATEGORIES.filter(
  (category) => category.promptUser,
);

function appMapSource(appName: string) {
  return `app-domain-map:${appName}`;
}

function sourceIdentifiersForDefinition(category: FilterCategoryDefinition) {
  return [
    ...category.sources,
    ...(category.appNames ?? []).map((appName) => appMapSource(appName)),
  ];
}

export async function ensureFilterCategoryDefinitions() {
  const activeKeys = FILTER_CATEGORIES.map((category) => category.key);
  const activeNames = FILTER_CATEGORIES.map((category) => category.name);

  for (const category of FILTER_CATEGORIES) {
    const sourceMetadata = sourceIdentifiersForDefinition(category).map((url) => ({
      lastSyncedAt: null,
      status: "per_client_rules",
      url,
    })) satisfies Prisma.InputJsonValue;
    const existing = await prisma.filterCategory.findUnique({
      where: { key: category.key },
      select: { id: true, sourceMetadata: true },
    });

    if (existing) {
      await prisma.filterCategory.update({
        where: { id: existing.id },
        data: {
          approxDomainCount: category.approxDomainCount,
          cachedDomains: Prisma.JsonNull,
          description: category.description,
          name: category.name,
          sourceMetadata,
        },
      });
      continue;
    }

    await prisma.filterCategory.create({
      data: {
        approxDomainCount: category.approxDomainCount,
        description: category.description,
        key: category.key,
        name: category.name,
        sourceMetadata,
      },
    });
  }

  await prisma.filterCategory.deleteMany({
    where: { key: { notIn: activeKeys } },
  });
  await prisma.categoryBlocklistSource.deleteMany({
    where: { categoryName: { notIn: activeNames } },
  });
  await prisma.categoryDomainCache.deleteMany({
    where: { categoryName: { notIn: activeNames } },
  });
}

function contentHash(content: string) {
  return createHash("sha256").update(content).digest("hex");
}

function isValidDomain(domain: string) {
  return /^(?!-)(?:[a-z0-9-]{1,63}\.)+[a-z0-9-]{2,63}$/i.test(domain);
}

function domainFromRuleLine(line: string) {
  let value = line.trim().toLowerCase();

  if (!value || value.startsWith("!") || value.startsWith("#")) {
    return null;
  }

  if (
    value.startsWith("@@") ||
    value.includes("#") ||
    value.includes("$denyallow=") ||
    value.includes("$badfilter") ||
    value.includes("##") ||
    value.includes("#@#")
  ) {
    return null;
  }

  const tabOrCommentIndex = value.search(/\s[#;]/);
  if (tabOrCommentIndex > -1) {
    value = value.slice(0, tabOrCommentIndex).trim();
  }

  const hostsMatch = value.match(/^(?:0\.0\.0\.0|127\.0\.0\.1|::1)\s+(.+)$/);
  if (hostsMatch?.[1]) {
    value = hostsMatch[1];
  }

  if (value.startsWith("||")) {
    value = value.slice(2);
  }

  if (value.startsWith("|")) {
    value = value.replace(/^\|https?:\/\//, "");
    value = value.replace(/^\|/, "");
  }

  value = value
    .split("^")[0]
    .split("$")[0]
    .split("/")[0]
    .replace(/^\*\./, "")
    .replace(/^\.+|\.+$/g, "");

  const domain = normalizeDomain(value);

  if (!isValidDomain(domain) || domain.includes("*") || domain.includes("_")) {
    return null;
  }

  return domain;
}

export function parseCategoryDomains(content: string) {
  return [
    ...new Set(
      content
        .split(/\r?\n/)
        .map(domainFromRuleLine)
        .filter((domain): domain is string => Boolean(domain)),
    ),
  ].sort();
}

async function replaceCachedDomains(input: {
  categoryName: string;
  domains: string[];
  sourceUrl: string;
}) {
  await prisma.categoryDomainCache.deleteMany({
    where: {
      categoryName: input.categoryName,
      sourceUrl: input.sourceUrl,
    },
  });

  const chunkSize = 1000;
  for (let index = 0; index < input.domains.length; index += chunkSize) {
    const domains = input.domains.slice(index, index + chunkSize);

    if (domains.length === 0) {
      continue;
    }

    await prisma.categoryDomainCache.createMany({
      data: domains.map((domain) => ({
        categoryName: input.categoryName,
        domain,
        sourceUrl: input.sourceUrl,
      })),
    });
  }
}

export async function ensureCategoryDomainCache(categoryKey: string) {
  await ensureFilterCategoryDefinitions();
  const definition = getFilterCategoryDefinition(categoryKey);
  const now = new Date();
  const activeSourceUrls: string[] = [];
  const warnings: string[] = [];
  const desiredSourceUrls = sourceIdentifiersForDefinition(definition);

  await prisma.categoryDomainCache.deleteMany({
    where: {
      categoryName: definition.name,
      sourceUrl: { notIn: desiredSourceUrls },
    },
  });
  await prisma.categoryBlocklistSource.deleteMany({
    where: {
      categoryName: definition.name,
      url: { notIn: desiredSourceUrls },
    },
  });

  for (const sourceUrl of definition.sources) {
    const source = await prisma.categoryBlocklistSource.upsert({
      where: {
        categoryName_url: {
          categoryName: definition.name,
          url: sourceUrl,
        },
      },
      update: {
        enabled: true,
      },
      create: {
        categoryName: definition.name,
        enabled: true,
        url: sourceUrl,
      },
    });
    const cachedCount = await prisma.categoryDomainCache.count({
      where: {
        categoryName: definition.name,
        sourceUrl,
      },
    });

    if (source.lastFetchedAt && cachedCount > 0) {
      activeSourceUrls.push(sourceUrl);
      continue;
    }

    try {
      const response = await fetch(sourceUrl, {
        headers: {
          "User-Agent": "PhoneFilter/1.0",
        },
      });

      if (!response.ok) {
        warnings.push(
          `Skipped ${sourceUrl}: ${response.status} ${response.statusText}`,
        );
        await prisma.categoryBlocklistSource.update({
          where: {
            categoryName_url: {
              categoryName: definition.name,
              url: sourceUrl,
            },
          },
          data: {
            domainCount: cachedCount,
            enabled: cachedCount > 0,
            lastFetchedAt: now,
          },
        });
        continue;
      }

      const content = await response.text();
      const hash = contentHash(content);
      const domains = parseCategoryDomains(content);

      if (source.contentHash !== hash || cachedCount !== domains.length) {
        await replaceCachedDomains({
          categoryName: definition.name,
          domains,
          sourceUrl,
        });
      }

      await prisma.categoryBlocklistSource.update({
        where: {
          categoryName_url: {
            categoryName: definition.name,
            url: sourceUrl,
          },
        },
        data: {
          contentHash: hash,
          domainCount: domains.length,
          enabled: true,
          lastFetchedAt: now,
        },
      });
      activeSourceUrls.push(sourceUrl);
    } catch (error) {
      warnings.push(
        `Skipped ${sourceUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
      await prisma.categoryBlocklistSource.update({
        where: {
          categoryName_url: {
            categoryName: definition.name,
            url: sourceUrl,
          },
        },
        data: {
          domainCount: cachedCount,
          enabled: cachedCount > 0,
          lastFetchedAt: now,
        },
      });
    }
  }

  for (const appName of definition.appNames ?? []) {
    const sourceUrl = appMapSource(appName);
    const domains = [
      ...new Set(
        (APP_DOMAIN_MAP[appName] ?? [])
          .map((domain) => normalizeDomain(domain))
          .filter(Boolean),
      ),
    ].sort();

    await prisma.categoryBlocklistSource.upsert({
      where: {
        categoryName_url: {
          categoryName: definition.name,
          url: sourceUrl,
        },
      },
      update: {
        domainCount: domains.length,
        enabled: domains.length > 0,
        lastFetchedAt: now,
      },
      create: {
        categoryName: definition.name,
        domainCount: domains.length,
        enabled: domains.length > 0,
        lastFetchedAt: now,
        url: sourceUrl,
      },
    });

    if (domains.length === 0) {
      warnings.push(`No app-domain mapping found for ${appName}.`);
      continue;
    }

    await replaceCachedDomains({
      categoryName: definition.name,
      domains,
      sourceUrl,
    });
    activeSourceUrls.push(sourceUrl);
  }

  const cachedDomainCount = await prisma.categoryDomainCache.count({
    where: { categoryName: definition.name },
  });

  await prisma.filterCategory.updateMany({
    where: { key: categoryKey },
    data: {
      cachedDomainCount,
      lastSyncedAt: now,
    },
  });

  return {
    categoryName: definition.name,
    cachedDomainCount,
    sourceUrls: activeSourceUrls,
    warnings,
  };
}

export function getFilterCategoryDefinition(categoryKey: string) {
  const definition = FILTER_CATEGORIES.find((category) => category.key === categoryKey);

  if (!definition) {
    throw new Error(`Unknown category ${categoryKey}.`);
  }

  return definition;
}

export async function getFilterCategoryForPolicy(categoryKey: string) {
  await ensureFilterCategoryDefinitions();
  const definition = getFilterCategoryDefinition(categoryKey);

  const category = await prisma.filterCategory.findUniqueOrThrow({
    where: { key: categoryKey },
    select: {
      id: true,
      key: true,
      name: true,
    },
  });

  return {
    blocklistUrls: definition.sources,
    category,
    definition,
  };
}

export function categoryRuleNote(categoryKey: string) {
  return `Category block: ${categoryKey}`;
}
