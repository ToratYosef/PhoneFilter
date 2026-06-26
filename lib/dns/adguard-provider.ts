import {
  CategoryEnforcementMode,
  DefaultPolicy,
  DeviceStatus,
  DomainBlockReason,
  DnsPolicyAction,
  DnsStatus,
  PolicyAction,
  PolicyChangeStatus,
  PolicyStatus,
  Prisma,
  TargetType,
  WebsitePolicyAction,
  WebsitePolicyScope,
  WebsitePolicySource,
  type Device,
} from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import {
  ensureBlockyClientForDevice,
  syncBlockyConfig,
} from "@/lib/dns/blocky-provider";
import {
  CATEGORY_CHUNK_FILTER_PREFIX,
  enabledCategorySourceUrls,
} from "@/lib/dns/category-rule-chunks";
import { classifyBlockedDomain } from "@/lib/dns/classify-domain";
import {
  ensureCategoryDomainCache,
  ensureFilterCategoryDefinitions,
} from "@/lib/dns/filter-categories";
import { isBlockyDnsProvider } from "@/lib/dns/provider-config";
import { prisma } from "@/lib/prisma";
import { normalizeDomain } from "@/lib/utils";

type AdGuardQueryLogEntry = {
  client?: string;
  client_id?: string;
  client_info?: {
    name?: string;
  };
  domain?: string;
  host?: string;
  question?: {
    host?: string;
    name?: string;
  };
  reason?: string;
  status?: string;
  time?: string;
};

type AdGuardFilter = {
  enabled?: boolean;
  id?: number;
  last_updated?: string;
  name?: string;
  rules_count?: number;
  url?: string;
};

export type AdGuardClient = {
  name: string;
  ids?: string[];
  use_global_settings?: boolean;
  filtering_enabled?: boolean;
  parental_enabled?: boolean;
  safebrowsing_enabled?: boolean;
  safesearch_enabled?: boolean;
  safe_search?: Record<string, unknown>;
  use_global_blocked_services?: boolean;
  blocked_services?: string[];
  upstreams?: string[];
  tags?: string[];
  ignore_querylog?: boolean;
  ignore_statistics?: boolean;
};

export type AdGuardAutoClient = {
  ip: string;
  name?: string;
  source?: string;
};

export type DeviceDnsActivityEntry = {
  blockReason?: string;
  clientName: string;
  domain: string;
  id: string;
  reason?: string | null;
  source: "adguard" | "blocky" | "database";
  status: "ALLOWED" | "BLOCKED";
  technical: boolean;
  timestamp: Date;
};

type ProviderWriteResult = {
  metadata: Prisma.InputJsonObject;
  status: (typeof PolicyChangeStatus)[keyof typeof PolicyChangeStatus];
};

type DnsRuleEntry = {
  action: WebsitePolicyAction;
  comment: string;
  deviceId?: string;
  domain: string;
  globalFallback?: boolean;
  priority: number;
  rule: string;
  websiteRuleId?: string;
};

const PHONEFILTER_CATEGORY_START = "! PhoneFilter category start";
const PHONEFILTER_CATEGORY_END = "! PhoneFilter category end";
const LEGACY_PHONEFILTER_CATEGORY_FILTER_PREFIX = "PhoneFilter Category:";

function configuredBaseUrl() {
  const baseUrl = process.env.ADGUARD_BASE_URL?.trim().replace(/\/$/, "");
  const username = process.env.ADGUARD_USERNAME?.trim();
  const password = process.env.ADGUARD_PASSWORD;

  if (!baseUrl || !username || !password) {
    return null;
  }

  return {
    baseUrl: baseUrl.endsWith("/control")
      ? baseUrl.slice(0, -"/control".length)
      : baseUrl,
    password,
    username,
  };
}

function authHeader(username: string, password: string) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

async function adguardRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T | null> {
  const config = configuredBaseUrl();

  if (!config) {
    return null;
  }

  const controlPath = path.startsWith("/control/")
    ? path
    : `/control${path.startsWith("/") ? path : `/${path}`}`;
  const response = await fetch(`${config.baseUrl}${controlPath}`, {
    ...init,
    headers: {
      Authorization: authHeader(config.username, config.password),
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });

  if (!response.ok) {
    const body = await response.text();
    const details = body.trim() ? `: ${body.trim()}` : "";
    throw new Error(
      `AdGuard API ${controlPath} failed with ${response.status}${details}`,
    );
  }

  if (response.headers.get("content-type")?.includes("application/json")) {
    return (await response.json()) as T;
  }

  return null;
}

function escapeClient(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export function generatedAdGuardClientName(deviceCode: string) {
  return deviceCode.trim();
}

function deviceCodeClientName(device: Pick<Device, "deviceCode">) {
  return generatedAdGuardClientName(device.deviceCode);
}

function clientSelector(client: string) {
  return `$client='${escapeClient(client)}'`;
}

function clientSelectorForDevice(device: Pick<Device, "deviceCode">) {
  const client = deviceCodeClientName(device);

  return clientSelector(client);
}

function phoneFilterComment(input: {
  action: WebsitePolicyAction;
  clientName?: string | null;
  deviceCode?: string;
  domain: string;
  globalFallback?: boolean;
  id: string;
  scope: WebsitePolicyScope;
  source?: string;
}) {
  return [
    "! PhoneFilter",
    `device=${input.deviceCode ?? "GLOBAL"}`,
    `client=${input.clientName ?? "GLOBAL"}`,
    `action=${input.action}`,
    `domain=${input.domain}`,
    `id=${input.id}`,
    `scope=${input.scope}`,
    input.source ? `source=${input.source}` : null,
    input.globalFallback ? "warning=no-adguard-client-linked" : null,
  ]
    .filter(Boolean)
    .join(" ");
}

function ruleLineFor(
  action: WebsitePolicyAction,
  domain: string,
  clientSelector?: string,
) {
  const rule =
    action === WebsitePolicyAction.ALLOW ? `@@||${domain}^` : `||${domain}^`;

  return clientSelector ? `${rule}${clientSelector}` : rule;
}

function removePhoneFilterManagedRules(rules: string[]) {
  const nextRules: string[] = [];

  for (let index = 0; index < rules.length; index += 1) {
    const line = rules[index] ?? "";

    if (line.startsWith(PHONEFILTER_CATEGORY_START)) {
      while (index + 1 < rules.length) {
        index += 1;
        const blockLine = rules[index] ?? "";
        if (blockLine.startsWith(PHONEFILTER_CATEGORY_END)) {
          break;
        }
      }
      continue;
    }

    if (line.startsWith("! PhoneFilter ")) {
      const following = rules[index + 1] ?? "";
      if (following.startsWith("@@||") || following.startsWith("||")) {
        index += 1;
      }
      continue;
    }

    nextRules.push(line);
  }

  return nextRules;
}

function removePhoneFilterManagedRulesForClient(rules: string[], clientName: string) {
  const nextRules: string[] = [];
  const clientSelector = `$client='${clientName}'`;

  for (let index = 0; index < rules.length; index += 1) {
    const line = rules[index] ?? "";
    const following = rules[index + 1] ?? "";

    if (line.startsWith(PHONEFILTER_CATEGORY_START)) {
      const block = [line];
      while (index + 1 < rules.length) {
        index += 1;
        const blockLine = rules[index] ?? "";
        block.push(blockLine);
        if (blockLine.startsWith(PHONEFILTER_CATEGORY_END)) {
          break;
        }
      }

      const belongsToClient = block.some(
        (blockLine) =>
          blockLine.includes(`client=${clientName}`) ||
          blockLine.includes(clientSelector),
      );

      if (!belongsToClient) {
        for (const blockLine of block) {
          nextRules.push(blockLine);
        }
      }
      continue;
    }

    const isManagedPair =
      line.startsWith("! PhoneFilter ") &&
      (line.includes(`client=${clientName}`) || following.includes(clientSelector));

    if (isManagedPair) {
      if (following.startsWith("@@||") || following.startsWith("||")) {
        index += 1;
      }
      continue;
    }

    nextRules.push(line);
  }

  return nextRules;
}

async function getUserRules() {
  const status = await adguardRequest<{
    rules?: string[];
    user_rules?: string[];
    userRules?: string[];
  }>("/filtering/status");

  return status?.user_rules ?? status?.userRules ?? status?.rules ?? [];
}

async function setUserRules(rules: string[]) {
  await adguardRequest("/filtering/set_rules", {
    body: JSON.stringify({ rules }),
    method: "POST",
  });
}

async function getFilteringStatus() {
  return adguardRequest<{
    enabled?: boolean;
    filters?: AdGuardFilter[];
    interval?: number;
    user_rules?: string[];
    userRules?: string[];
    whitelist_filters?: AdGuardFilter[];
  }>("/control/filtering/status");
}

export async function getAdGuardBlocklists() {
  const status = await getFilteringStatus();

  return {
    configured: Boolean(configuredBaseUrl()),
    filters: status?.filters ?? [],
  };
}

function isUrlAlreadyExistsError(error: unknown) {
  return (
    error instanceof Error &&
    error.message.toLowerCase().includes("url already exists")
  );
}

async function addFilterUrl(input: {
  name: string;
  url: string;
}) {
  let alreadyExists = false;

  try {
    await adguardRequest("/control/filtering/add_url", {
      body: JSON.stringify({
        name: input.name,
        url: input.url,
      }),
      method: "POST",
    });
  } catch (error) {
    if (!isUrlAlreadyExistsError(error)) {
      throw error;
    }

    alreadyExists = true;
  }

  return { alreadyExists };
}

async function removeFilterUrl(url: string) {
  await adguardRequest("/filtering/remove_url", {
    body: JSON.stringify({
      url,
      whitelist: false,
    }),
    method: "POST",
  });
}

async function refreshFilterUrls() {
  await adguardRequest("/control/filtering/refresh", {
    body: JSON.stringify({ force: false, whitelist: false }),
    method: "POST",
  });
}

export async function addGlobalSafetyBlocklistUrl(input: {
  name: string;
  url: string;
}) {
  const { alreadyExists } = await addFilterUrl(input);

  await refreshFilterUrls();

  return { alreadyExists, configured: Boolean(configuredBaseUrl()) };
}

async function removeLegacyPhoneFilterCategoryBlocklists() {
  const status = await getFilteringStatus();
  const legacyFilters = (status?.filters ?? []).filter((filter) =>
    (filter.name ?? "").startsWith(LEGACY_PHONEFILTER_CATEGORY_FILTER_PREFIX),
  );

  for (const filter of legacyFilters) {
    if (!filter.url) {
      continue;
    }

    await removeFilterUrl(filter.url);
  }

  if (legacyFilters.length > 0) {
    await refreshFilterUrls();
  }

  return legacyFilters.length;
}

function isPhoneFilterCategoryChunkFilter(filter: AdGuardFilter) {
  return (filter.name ?? "").startsWith(CATEGORY_CHUNK_FILTER_PREFIX);
}

export async function cleanupPhoneFilterCategoryChunkBlocklists() {
  if (!configuredBaseUrl()) {
    return {
      configured: false,
      removedCount: 0,
      removedNames: [] as string[],
    };
  }

  const status = await getFilteringStatus();
  const chunkFilters = (status?.filters ?? []).filter(isPhoneFilterCategoryChunkFilter);
  const removedNames: string[] = [];

  for (const filter of chunkFilters) {
    if (!filter.url) {
      continue;
    }

    await removeFilterUrl(filter.url);
    removedNames.push(filter.name ?? filter.url);
  }

  if (removedNames.length > 0) {
    await refreshFilterUrls();
  }

  return {
    configured: true,
    removedCount: removedNames.length,
    removedNames,
  };
}

export async function syncCategoryBlocklistsToAdGuard(input: {
  categoryKey?: string;
  categoryName?: string;
  deviceId?: string;
} = {}) {
  if (isBlockyDnsProvider()) {
    const result = await syncBlockyConfig({ deviceId: input.deviceId });
    const error = "error" in result ? result.error : null;

    return {
      configured: result.configured,
      provider: "blocky",
      removedChunkBlocklistCount: 0,
      ruleCount: result.ruleCount,
      status: result.status,
      warnings: error ? [error] : [],
    };
  }

  await ensureFilterCategoryDefinitions();

  const where: Prisma.DeviceCategoryPolicyWhereInput = {
    ...(input.deviceId ? { deviceId: input.deviceId } : {}),
    ...(input.categoryName ? { categoryName: input.categoryName } : {}),
    ...(input.categoryKey ? { category: { key: input.categoryKey } } : {}),
  };
  const policies = await prisma.deviceCategoryPolicy.findMany({
    where,
    include: {
      category: true,
      device: true,
    },
    orderBy: { updatedAt: "asc" },
  });
  const policyIds = policies.map((policy) => policy.id);

  if (!configuredBaseUrl()) {
    await prisma.deviceCategoryPolicy.updateMany({
      data: {
        syncMessage:
          "ADGUARD_BASE_URL, ADGUARD_USERNAME, or ADGUARD_PASSWORD is missing.",
        syncedToAdGuard: false,
      },
      where: { ...where, enabled: true },
    });

    return {
      configured: false,
      ruleCount: 0,
      removedChunkBlocklistCount: 0,
      warnings: ["AdGuard Home environment variables are not configured."],
    };
  }

  try {
    const now = new Date();
    const enabledPerClientPolicies = policies.filter(
      (policy) =>
        policy.enabled &&
        policy.enforcementMode === CategoryEnforcementMode.PER_CLIENT_RULES,
    );
    const categoriesToCache = [
      ...new Set(enabledPerClientPolicies.map((policy) => policy.category.key)),
    ];
    const cacheResultByCategoryKey = new Map<
      string,
      Awaited<ReturnType<typeof ensureCategoryDomainCache>>
    >();

    for (const categoryKey of categoriesToCache) {
      cacheResultByCategoryKey.set(
        categoryKey,
        await ensureCategoryDomainCache(categoryKey),
      );
    }

    const messagesByPolicyId = new Map<string, string>();
    const syncedPolicyIds = new Set<string>();
    let ruleCount = 0;
    const removedLegacyBlocklistCount =
      await removeLegacyPhoneFilterCategoryBlocklists();
    const removedChunkBlocklists = await cleanupPhoneFilterCategoryChunkBlocklists();

    for (const policy of enabledPerClientPolicies) {
      const sourceUrls =
        cacheResultByCategoryKey.get(policy.category.key)?.sourceUrls;
      const cachedDomainCount = await cachedCategoryDomainRowCount(
        policy.category.name,
        sourceUrls,
      );
      const sourceWarnings =
        cacheResultByCategoryKey.get(policy.category.key)?.warnings ?? [];

      if (cachedDomainCount === 0) {
        messagesByPolicyId.set(
          policy.id,
          [
            "No cached domains found for this category. Enable sync again after the source is reachable.",
            ...sourceWarnings,
          ].join(" "),
        );
        continue;
      }

      ruleCount += cachedDomainCount;
      syncedPolicyIds.add(policy.id);

      if (sourceWarnings.length > 0) {
        messagesByPolicyId.set(policy.id, sourceWarnings.join(" "));
      }
    }

    const providerResult = await syncAllPhoneFilterDnsRules(
      input.deviceId ? { deviceId: input.deviceId } : {},
    );
    const syncFailed = providerResult.status === PolicyChangeStatus.FAILED;
    const providerMetadata = providerResult.metadata as Record<string, unknown>;
    const providerMessage =
      typeof providerMetadata.error === "string"
        ? providerMetadata.error
        : typeof providerMetadata.reason === "string"
          ? providerMetadata.reason
          : null;

    if (policyIds.length > 0) {
      await prisma.$transaction(
        policies.map((policy) => {
          const isDisabled = !policy.enabled;
          const isPerClient =
            policy.enforcementMode === CategoryEnforcementMode.PER_CLIENT_RULES;
          const synced =
            isDisabled ||
            (isPerClient && syncedPolicyIds.has(policy.id) && !syncFailed);

          return prisma.deviceCategoryPolicy.update({
            where: { id: policy.id },
            data: {
              lastSyncedAt: now,
              syncMessage: syncFailed
                ? providerMessage
                : isPerClient
                  ? (messagesByPolicyId.get(policy.id) ?? null)
                  : "Global blocklist mode is reserved for system-wide safety filters.",
              syncedToAdGuard: synced,
            },
          });
        }),
      );
    }

    return {
      configured: true,
      removedChunkBlocklistCount: removedChunkBlocklists.removedCount,
      removedLegacyBlocklistCount,
      ruleCount,
      status: providerResult.status,
      warnings: [...messagesByPolicyId.values()],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    await prisma.deviceCategoryPolicy.updateMany({
      data: {
        syncMessage: message,
        syncedToAdGuard: false,
      },
      where: { id: { in: policyIds } },
    });

    return {
      configured: true,
      error: message,
      ruleCount: 0,
      totalDesiredUrls: 0,
      warnings: [message],
    };
  }
}

function normalizedClientName(name: string) {
  return name.trim();
}

function normalizedIdentifiers(identifiers: string[]) {
  return [...new Set(identifiers.map((identifier) => identifier.trim()).filter(Boolean))];
}

function clientPayload(name: string, identifiers: string[], existing?: AdGuardClient) {
  return {
    blocked_services: existing?.blocked_services ?? [],
    filtering_enabled: existing?.filtering_enabled ?? true,
    ids: normalizedIdentifiers(identifiers),
    ignore_querylog: existing?.ignore_querylog ?? false,
    ignore_statistics: existing?.ignore_statistics ?? false,
    name,
    parental_enabled: existing?.parental_enabled ?? false,
    safe_search: existing?.safe_search ?? {},
    safebrowsing_enabled: existing?.safebrowsing_enabled ?? false,
    safesearch_enabled: existing?.safesearch_enabled ?? false,
    tags: existing?.tags ?? [],
    upstreams: existing?.upstreams ?? [],
    use_global_blocked_services: existing?.use_global_blocked_services ?? true,
    use_global_settings: existing?.use_global_settings ?? true,
  } satisfies AdGuardClient;
}

function assertIdentifiersNotOwnedByAnotherClient(input: {
  clients: AdGuardClient[];
  identifiers: string[];
  name: string;
}) {
  const identifiers = new Set(input.identifiers);
  const owner = input.clients.find(
    (client) =>
      client.name !== input.name &&
      (client.ids ?? []).some((identifier) => identifiers.has(identifier)),
  );

  if (owner) {
    throw new Error(
      `Identifier is already assigned to AdGuard client "${owner.name}".`,
    );
  }
}

export async function getClients() {
  const response = await adguardRequest<{
    auto_clients?: AdGuardAutoClient[];
    clients?: AdGuardClient[];
    supported_tags?: string[];
  }>("/clients");

  return {
    autoClients: response?.auto_clients ?? [],
    clients: response?.clients ?? [],
    configured: Boolean(configuredBaseUrl()),
    supportedTags: response?.supported_tags ?? [],
  };
}

export async function createClient(name: string, identifiers: string[]) {
  const normalizedName = normalizedClientName(name);
  const normalizedIds = normalizedIdentifiers(identifiers);
  const { clients, configured } = await getClients();

  if (!configured) {
    throw new Error("AdGuard Home environment variables are not configured.");
  }

  if (clients.some((client) => client.name === normalizedName)) {
    throw new Error(`AdGuard client "${normalizedName}" already exists.`);
  }

  assertIdentifiersNotOwnedByAnotherClient({
    clients,
    identifiers: normalizedIds,
    name: normalizedName,
  });

  await adguardRequest("/clients/add", {
    body: JSON.stringify(clientPayload(normalizedName, normalizedIds)),
    method: "POST",
  });

  return clientPayload(normalizedName, normalizedIds);
}

export async function updateClient(name: string, identifiers: string[]) {
  const normalizedName = normalizedClientName(name);
  const normalizedIds = normalizedIdentifiers(identifiers);
  const { clients, configured } = await getClients();

  if (!configured) {
    throw new Error("AdGuard Home environment variables are not configured.");
  }
  const existing = clients.find((client) => client.name === normalizedName);

  if (!existing) {
    throw new Error(`AdGuard client "${normalizedName}" does not exist.`);
  }

  assertIdentifiersNotOwnedByAnotherClient({
    clients,
    identifiers: normalizedIds,
    name: normalizedName,
  });

  const data = clientPayload(normalizedName, normalizedIds, existing);

  await adguardRequest("/clients/update", {
    body: JSON.stringify({
      data,
      name: normalizedName,
    }),
    method: "POST",
  });

  return data;
}

export async function deleteClient(name: string) {
  const normalizedName = normalizedClientName(name);
  const { clients, configured } = await getClients();

  if (!configured) {
    throw new Error("AdGuard Home environment variables are not configured.");
  }

  const existing = clients.find((client) => client.name === normalizedName);

  if (!existing) {
    throw new Error(`AdGuard client "${normalizedName}" does not exist.`);
  }

  await adguardRequest("/clients/delete", {
    body: JSON.stringify({ name: normalizedName }),
    method: "POST",
  });

  const existingRules = await getUserRules();
  const nextRules = removePhoneFilterManagedRulesForClient(
    existingRules,
    normalizedName,
  );

  if (nextRules.length !== existingRules.length) {
    await setUserRules(nextRules);
  }

  return existing;
}

export async function linkClientToDevice(
  deviceId: string,
  clientName: string,
  clientId?: string,
) {
  const normalizedName = normalizedClientName(clientName);
  const linked = await prisma.device.update({
    where: { id: deviceId },
    data: {
      adguardClientId: clientId?.trim() || null,
      adguardClientName: normalizedName,
    },
  });

  return linked;
}

export async function ensureProfileClientForDevice(input: {
  clientId: string;
  device: Pick<Device, "adguardClientId" | "deviceCode" | "id">;
}) {
  return ensureDeviceCodeClientForDevice(input.device.id);
}

export async function ensureDeviceCodeClientForDevice(deviceId: string) {
  if (isBlockyDnsProvider()) {
    return ensureBlockyClientForDevice(deviceId);
  }

  const device = await prisma.device.findUniqueOrThrow({
    where: { id: deviceId },
    select: {
      deviceCode: true,
      id: true,
    },
  });
  const clientName = generatedAdGuardClientName(device.deviceCode);
  const identifier = clientName;
  const identifiers = [identifier];

  if (!configuredBaseUrl()) {
    return {
      clientName,
      configured: false,
      identifiers,
      message: "AdGuard Home environment variables are not configured.",
    };
  }

  const { clients } = await getClients();
  const existingClient = clients.find((client) => client.name === clientName);
  const client = existingClient
    ? await updateClient(clientName, identifiers)
    : await createClient(clientName, [identifier]);

  await linkClientToDevice(device.id, client.name, identifier);

  return {
    clientName: client.name,
    configured: true,
    identifiers: client.ids ?? identifiers,
    message: existingClient
      ? "AdGuard client updated for device-code ClientID."
      : "AdGuard client created for device-code ClientID.",
  };
}

export async function testClientQueries(clientName: string) {
  const normalizedName = normalizedClientName(clientName);
  const normalizedNameLower = normalizedName.toLowerCase();
  const params = new URLSearchParams({
    limit: "100",
    search: normalizedName,
  });
  const response = await adguardRequest<{ data?: AdGuardQueryLogEntry[] }>(
    `/querylog?${params.toString()}`,
  );
  const entries = response?.data ?? [];

  return entries
    .filter((entry) => {
      const client = queryClient(entry).toLowerCase();
      return client === normalizedNameLower || client.includes(normalizedNameLower);
    })
    .slice(0, 25);
}

async function websiteRuleEntries(input: { deviceId?: string } = {}) {
  const rules = await prisma.websitePolicyRule.findMany({
    where: {
      ...(input.deviceId ? { deviceId: input.deviceId } : {}),
    },
    include: {
      device: true,
      user: {
        include: {
          devices: {
            where: { status: { not: DeviceStatus.ARCHIVED } },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  const entries: DnsRuleEntry[] = [];
  const ruleIdsWithTargets = new Set<string>();
  const ruleIdsWithoutTargets = new Set<string>();
  const ruleIdsGlobalFallback = new Set<string>();

  for (const rule of rules) {
    const domain = normalizeDomain(rule.domain);

    if (rule.source === WebsitePolicySource.SYSTEM) {
      ruleIdsWithoutTargets.add(rule.id);
      continue;
    }

    if (rule.scope !== WebsitePolicyScope.DEVICE) {
      ruleIdsWithoutTargets.add(rule.id);
      continue;
    }

    const targetDevices = rule.device ? [rule.device] : [];

    if (targetDevices.length === 0) {
      ruleIdsWithoutTargets.add(rule.id);
      continue;
    }

    for (const device of targetDevices) {
      const clientName = deviceCodeClientName(device);

      entries.push({
        action: rule.action,
        comment: phoneFilterComment({
          action: rule.action,
          clientName,
          deviceCode: device.deviceCode,
          domain,
          id: rule.id,
          scope: rule.scope,
        }),
        deviceId: device.id,
        domain,
        globalFallback: false,
        priority: 0,
        rule: ruleLineFor(rule.action, domain, clientSelectorForDevice(device)),
        websiteRuleId: rule.id,
      });
      ruleIdsWithTargets.add(rule.id);
    }
  }

  return { entries, ruleIdsGlobalFallback, ruleIdsWithTargets, ruleIdsWithoutTargets };
}

function orderAndDedupeRules(entries: DnsRuleEntry[]) {
  const ordered = [...entries].sort((a, b) => {
    if (a.action !== b.action) {
      return a.action === WebsitePolicyAction.ALLOW ? -1 : 1;
    }

    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }

    return a.rule.localeCompare(b.rule);
  });

  const seenRules = new Set<string>();
  const uniqueEntries: DnsRuleEntry[] = [];

  for (const entry of ordered) {
    if (seenRules.has(entry.rule)) {
      continue;
    }

    seenRules.add(entry.rule);
    uniqueEntries.push(entry);
  }

  return uniqueEntries;
}

function categoryDomainCacheWhere(categoryName: string, sourceUrls?: string[]) {
  return {
    categoryName,
    ...(sourceUrls && sourceUrls.length > 0
      ? { sourceUrl: { in: sourceUrls } }
      : {}),
  } satisfies Prisma.CategoryDomainCacheWhereInput;
}

async function cachedCategoryDomainRowCount(
  categoryName: string,
  sourceUrls?: string[],
) {
  return prisma.categoryDomainCache.count({
    where: categoryDomainCacheWhere(categoryName, sourceUrls),
  });
}

async function forEachCachedCategoryDomain(
  categoryName: string,
  sourceUrls: string[] | undefined,
  onDomain: (domain: string) => void,
) {
  const batchSize = 5000;
  let lastDomain: string | undefined;

  while (true) {
    const rows = await prisma.categoryDomainCache.findMany({
      distinct: ["domain"],
      orderBy: { domain: "asc" },
      select: { domain: true },
      take: batchSize,
      where: {
        ...categoryDomainCacheWhere(categoryName, sourceUrls),
        ...(lastDomain ? { domain: { gt: lastDomain } } : {}),
      },
    });

    if (rows.length === 0) {
      break;
    }

    for (const row of rows) {
      onDomain(row.domain);
    }

    lastDomain = rows[rows.length - 1]?.domain;

    if (rows.length < batchSize || !lastDomain) {
      break;
    }
  }
}

async function categoryRuleBlocks(input: { deviceId?: string } = {}) {
  const policies = await prisma.deviceCategoryPolicy.findMany({
    where: {
      ...(input.deviceId ? { deviceId: input.deviceId } : {}),
      enabled: true,
      enforcementMode: CategoryEnforcementMode.PER_CLIENT_RULES,
    },
    include: {
      category: true,
      device: true,
    },
    orderBy: [{ device: { deviceCode: "asc" } }, { category: { name: "asc" } }],
  });
  const lines: string[] = [];
  let ruleCount = 0;

  for (const policy of policies) {
    const clientName = deviceCodeClientName(policy.device);
    const sourceUrls = await enabledCategorySourceUrls(policy.category.name);
    const cachedDomainRows = await cachedCategoryDomainRowCount(
      policy.category.name,
      sourceUrls,
    );

    if (cachedDomainRows === 0) {
      continue;
    }

    lines.push(
      `${PHONEFILTER_CATEGORY_START} device=${policy.device.deviceCode} category=${policy.category.name} client=${clientName} policy=${policy.id} mode=PER_CLIENT_RULES total=${cachedDomainRows}`,
    );

    await forEachCachedCategoryDomain(policy.category.name, sourceUrls, (domain) => {
      lines.push(`||${domain}^${clientSelector(clientName)}`);
      ruleCount += 1;
    });

    lines.push(
      `${PHONEFILTER_CATEGORY_END} device=${policy.device.deviceCode} category=${policy.category.name} client=${clientName} policy=${policy.id}`,
    );
  }

  return { lines, ruleCount };
}

async function buildManagedRuleEntries(input: { deviceId?: string } = {}) {
  const websiteRules = await websiteRuleEntries(input);

  return {
    entries: orderAndDedupeRules(websiteRules.entries),
    globalFallbackCount: websiteRules.entries.filter((entry) => entry.globalFallback)
      .length,
    ruleIdsGlobalFallback: websiteRules.ruleIdsGlobalFallback,
    ruleIdsWithTargets: websiteRules.ruleIdsWithTargets,
    ruleIdsWithoutTargets: websiteRules.ruleIdsWithoutTargets,
  };
}

async function updateWebsiteRuleSyncStatus(input: {
  deviceId?: string;
  providerResult: ProviderWriteResult;
  ruleIdsGlobalFallback: Set<string>;
  ruleIdsWithTargets: Set<string>;
  ruleIdsWithoutTargets: Set<string>;
}) {
  const allRules = await prisma.websitePolicyRule.findMany({
    where: {
      ...(input.deviceId ? { deviceId: input.deviceId } : {}),
    },
    select: { id: true },
  });
  const allRuleIds = allRules.map((rule) => rule.id);

  if (allRuleIds.length === 0) {
    return;
  }

  const now = new Date();
  const configured = Boolean(input.providerResult.metadata.configured);
  const message =
    typeof input.providerResult.metadata.error === "string"
      ? input.providerResult.metadata.error
      : typeof input.providerResult.metadata.reason === "string"
        ? input.providerResult.metadata.reason
        : null;

  if (!configured) {
    await prisma.websitePolicyRule.updateMany({
      where: { id: { in: allRuleIds } },
      data: {
        lastSyncedAt: null,
        syncMessage: message,
        syncStatus: PolicyChangeStatus.QUEUED,
      },
    });
    return;
  }

  if (input.providerResult.status === PolicyChangeStatus.FAILED) {
    await prisma.websitePolicyRule.updateMany({
      where: { id: { in: allRuleIds } },
      data: {
        syncMessage: message,
        syncStatus: PolicyChangeStatus.FAILED,
      },
    });
    return;
  }

  const generatedIds = [...input.ruleIdsWithTargets];
  const fallbackIds = [...input.ruleIdsGlobalFallback].filter((id) =>
    input.ruleIdsWithTargets.has(id),
  );
  const skippedIds = [...input.ruleIdsWithoutTargets].filter(
    (id) => !input.ruleIdsWithTargets.has(id),
  );
  const fullyScopedIds = generatedIds.filter((id) => !input.ruleIdsGlobalFallback.has(id));

  if (fullyScopedIds.length > 0) {
    await prisma.websitePolicyRule.updateMany({
      where: { id: { in: fullyScopedIds } },
      data: {
        lastSyncedAt: now,
        syncMessage: null,
        syncStatus: PolicyChangeStatus.SENT,
      },
    });
  }

  if (fallbackIds.length > 0) {
    await prisma.websitePolicyRule.updateMany({
      where: { id: { in: fallbackIds } },
      data: {
        lastSyncedAt: now,
        syncMessage: "Rule uses the device-code AdGuard client selector.",
        syncStatus: PolicyChangeStatus.SENT,
      },
    });
  }

  if (skippedIds.length > 0) {
    await prisma.websitePolicyRule.updateMany({
      where: { id: { in: skippedIds } },
      data: {
        lastSyncedAt: null,
        syncMessage: "No matching device target is available for this scoped rule.",
        syncStatus: PolicyChangeStatus.QUEUED,
      },
    });
  }
}

async function syncAllPhoneFilterDnsRules(input: { deviceId?: string } = {}) {
  if (isBlockyDnsProvider()) {
    const result = await syncBlockyConfig({ deviceId: input.deviceId });
    const error = "error" in result ? result.error : null;

    return {
      metadata: {
        configPath: result.configPath ?? null,
        configured: result.configured,
        deviceId: input.deviceId ?? null,
        error,
        provider: "blocky",
        reloadCommand: result.reloadCommand ?? null,
        ruleCount: result.ruleCount,
      },
      status: result.status,
    } satisfies ProviderWriteResult;
  }

  const managedRules = await buildManagedRuleEntries(input);
  const categoryRules = await categoryRuleBlocks(input);
  const totalRuleCount = managedRules.entries.length + categoryRules.ruleCount;
  const scopedDevice = input.deviceId
    ? await prisma.device.findUnique({
        where: { id: input.deviceId },
        select: { deviceCode: true },
      })
    : null;

  if (!configuredBaseUrl()) {
    const providerResult = {
      metadata: {
        configured: false,
        deviceId: input.deviceId ?? null,
        globalFallbackCount: managedRules.globalFallbackCount,
        provider: "adguard-home",
        reason: "ADGUARD_BASE_URL, ADGUARD_USERNAME, or ADGUARD_PASSWORD is missing",
        ruleCount: totalRuleCount,
      },
      status: PolicyChangeStatus.QUEUED,
    } satisfies ProviderWriteResult;

    await updateWebsiteRuleSyncStatus({
      deviceId: input.deviceId,
      providerResult,
      ruleIdsGlobalFallback: managedRules.ruleIdsGlobalFallback,
      ruleIdsWithTargets: managedRules.ruleIdsWithTargets,
      ruleIdsWithoutTargets: managedRules.ruleIdsWithoutTargets,
    });

    return providerResult;
  }

  try {
    const existingRules = await getUserRules();
    const unmanagedRules = scopedDevice
      ? removePhoneFilterManagedRulesForClient(
          existingRules,
          deviceCodeClientName(scopedDevice),
        )
      : removePhoneFilterManagedRules(existingRules);
    const phoneFilterRules: string[] = [];

    for (const entry of managedRules.entries) {
      phoneFilterRules.push(entry.comment, entry.rule);
    }

    for (const line of categoryRules.lines) {
      phoneFilterRules.push(line);
    }

    for (const rule of unmanagedRules) {
      phoneFilterRules.push(rule);
    }

    await setUserRules(phoneFilterRules);

    const providerResult = {
      metadata: {
        configured: true,
        deviceId: input.deviceId ?? null,
        provider: "adguard-home",
        globalFallbackCount: managedRules.globalFallbackCount,
        categoryRuleCount: categoryRules.ruleCount,
        ruleCount: totalRuleCount,
      },
      status: PolicyChangeStatus.SENT,
    } satisfies ProviderWriteResult;

    await updateWebsiteRuleSyncStatus({
      deviceId: input.deviceId,
      providerResult,
      ruleIdsGlobalFallback: managedRules.ruleIdsGlobalFallback,
      ruleIdsWithTargets: managedRules.ruleIdsWithTargets,
      ruleIdsWithoutTargets: managedRules.ruleIdsWithoutTargets,
    });

    return providerResult;
  } catch (error) {
    const providerResult = {
      metadata: {
        configured: true,
        deviceId: input.deviceId ?? null,
        error: error instanceof Error ? error.message : String(error),
        globalFallbackCount: managedRules.globalFallbackCount,
        provider: "adguard-home",
        categoryRuleCount: categoryRules.ruleCount,
        ruleCount: totalRuleCount,
      },
      status: PolicyChangeStatus.FAILED,
    } satisfies ProviderWriteResult;

    await updateWebsiteRuleSyncStatus({
      deviceId: input.deviceId,
      providerResult,
      ruleIdsGlobalFallback: managedRules.ruleIdsGlobalFallback,
      ruleIdsWithTargets: managedRules.ruleIdsWithTargets,
      ruleIdsWithoutTargets: managedRules.ruleIdsWithoutTargets,
    });

    return providerResult;
  }
}

async function recordPolicyChanges(input: {
  action: DnsPolicyAction;
  deviceId: string;
  domain: string;
  providerResult: ProviderWriteResult;
  targetId: string;
}) {
  const policyAction =
    input.action === DnsPolicyAction.ALLOW_DOMAIN
      ? PolicyAction.ALLOW
      : input.action === DnsPolicyAction.BLOCK_DOMAIN
        ? PolicyAction.BLOCK
        : PolicyAction.SYNC;

  const [dnsPolicyChange, policyChange] = await prisma.$transaction([
    prisma.dnsPolicyChange.create({
      data: {
        action: input.action,
        deviceId: input.deviceId,
        domain: input.domain,
        metadata: input.providerResult.metadata,
        status: input.providerResult.status,
      },
    }),
    prisma.policyChange.create({
      data: {
        action: policyAction,
        deviceId: input.deviceId,
        metadata: {
          ...input.providerResult.metadata,
          domain: input.domain,
        },
        status: input.providerResult.status,
        targetId: input.targetId,
        targetType: TargetType.WEBSITE,
      },
    }),
  ]);

  return { dnsPolicyChange, policyChange };
}

async function recordSyncEvents(input: {
  actorId?: string;
  deviceIds?: string[];
  providerResult: ProviderWriteResult;
  targetType: TargetType;
}) {
  const devices = await prisma.device.findMany({
    where: input.deviceIds ? { id: { in: input.deviceIds } } : undefined,
    select: { id: true },
  });

  if (devices.length > 0) {
    await prisma.$transaction(
      devices.flatMap((device) => [
        prisma.dnsPolicyChange.create({
          data: {
            action: DnsPolicyAction.SYNC_DNS,
            deviceId: device.id,
            domain: "*",
            metadata: input.providerResult.metadata,
            status: input.providerResult.status,
          },
        }),
        prisma.policyChange.create({
          data: {
            action: PolicyAction.SYNC,
            deviceId: device.id,
            metadata: input.providerResult.metadata,
            status: input.providerResult.status,
            targetId: device.id,
            targetType: input.targetType,
          },
        }),
      ]),
    );
  }

  await logAudit({
    actorId: input.actorId,
    action: "ADGUARD_SYNC_PHONEFILTER_RULES",
    targetType: "DNS",
    metadata: input.providerResult.metadata,
  });
}

async function upsertDeviceWebsiteRule(input: {
  action: WebsitePolicyAction;
  actorId?: string;
  deviceId: string;
  domain: string;
  source: WebsitePolicySource;
}) {
  const existing = await prisma.websitePolicyRule.findFirst({
    where: {
      action: input.action,
      deviceId: input.deviceId,
      domain: input.domain,
      scope: WebsitePolicyScope.DEVICE,
      source: input.source,
    },
    orderBy: { createdAt: "asc" },
  });

  if (existing) {
    return prisma.websitePolicyRule.update({
      where: { id: existing.id },
      data: {
        createdById: input.actorId ?? null,
        source: input.source,
      },
    });
  }

  return prisma.websitePolicyRule.create({
    data: {
      action: input.action,
      createdById: input.actorId ?? null,
      deviceId: input.deviceId,
      domain: input.domain,
      scope: WebsitePolicyScope.DEVICE,
      source: input.source,
    },
  });
}

export async function testConnection() {
  const status = await adguardRequest<Record<string, unknown>>("/status");
  return {
    configured: Boolean(configuredBaseUrl()),
    ok: Boolean(status),
    status,
  };
}

export async function getQueryLog(limit = 200) {
  const params = new URLSearchParams({ limit: String(limit) });
  const response = await adguardRequest<{ data?: AdGuardQueryLogEntry[] }>(
    `/querylog?${params.toString()}`,
  );

  return response?.data ?? [];
}

function queryDomain(entry: AdGuardQueryLogEntry) {
  return normalizeDomain(
    entry.question?.host ?? entry.question?.name ?? entry.domain ?? entry.host ?? "",
  );
}

function queryClient(entry: AdGuardQueryLogEntry) {
  return (
    entry.client_info?.name ??
    entry.client_id ??
    entry.client ??
    ""
  ).trim();
}

function isBlockedEntry(entry: AdGuardQueryLogEntry) {
  const reason = String(entry.reason ?? "").toLowerCase();
  const status = String(entry.status ?? "").toLowerCase();
  return (
    status.includes("block") ||
    status.includes("refused") ||
    reason.startsWith("filtered") ||
    reason.includes("block") ||
    reason.includes("safebrowsing") ||
    reason.includes("parental")
  );
}

function isTechnicalDomain(domain: string, reason?: string | null) {
  const classification = classifyBlockedDomain(domain, reason ?? undefined);

  const technicalReasons: DomainBlockReason[] = [
    DomainBlockReason.ADS_TRACKERS,
    DomainBlockReason.CDN,
    DomainBlockReason.TELEMETRY,
  ];

  return technicalReasons.includes(classification.blockReason);
}

function queryLogStatus(entry: AdGuardQueryLogEntry): "ALLOWED" | "BLOCKED" {
  return isBlockedEntry(entry) ? "BLOCKED" : "ALLOWED";
}

async function ingestRemoteQueryLogForDevice(deviceId: string) {
  if (isBlockyDnsProvider() || !configuredBaseUrl()) {
    return;
  }

  const device = await prisma.device.findUnique({
    where: { id: deviceId },
  });

  if (!device) {
    return;
  }

  const entries = await getQueryLog(200);
  const deviceClientHints = [
    device.adguardClientId,
    device.adguardClientName,
    device.deviceCode,
  ]
    .filter(Boolean)
    .map((value) => String(value).toLowerCase());

  for (const entry of entries) {
    const domain = queryDomain(entry);
    const client = queryClient(entry);
    const clientLower = client.toLowerCase();

    if (!domain || !isBlockedEntry(entry)) {
      continue;
    }

    if (
      deviceClientHints.length > 0 &&
      !deviceClientHints.some((hint) => clientLower.includes(hint))
    ) {
      continue;
    }

    const timestamp = entry.time ? new Date(entry.time) : new Date();
    const duplicate = await prisma.dnsQuery.findFirst({
      where: {
        deviceId,
        domain,
        timestamp,
      },
      select: { id: true },
    });

    if (duplicate) {
      continue;
    }

    const classification = classifyBlockedDomain(domain, entry.reason);

    await prisma.dnsQuery.create({
      data: {
        blockReason: classification.blockReason,
        clientName: client || device.adguardClientName,
        deviceCode: device.deviceCode,
        deviceId,
        domain,
        isRequestable: classification.isRequestable,
        isUserFacing: classification.isUserFacing,
        reason: entry.reason,
        status: DnsStatus.BLOCKED,
        timestamp,
      },
    });
  }
}

export async function getRequestableBlockedQueries(deviceId: string) {
  await ingestRemoteQueryLogForDevice(deviceId).catch(() => undefined);

  return prisma.dnsQuery.findMany({
    where: {
      deviceId,
      isRequestable: true,
      isUserFacing: true,
      status: DnsStatus.BLOCKED,
    },
    include: {
      device: {
        include: { owner: true },
      },
    },
    orderBy: { timestamp: "desc" },
    take: 25,
  });
}

export async function allowDomainForDevice(
  deviceId: string,
  domain: string,
  actorId?: string,
) {
  const normalizedDomain = normalizeDomain(domain);
  const [device, website] = await Promise.all([
    prisma.device.findUniqueOrThrow({ where: { id: deviceId } }),
    prisma.website.upsert({
      where: { domain: normalizedDomain },
      update: {},
      create: {
        category: "Website",
        defaultPolicy: DefaultPolicy.BLOCKED,
        description: `${normalizedDomain} website policy.`,
        domain: normalizedDomain,
      },
    }),
  ]);

  const [policy] = await prisma.$transaction([
    prisma.deviceWebsitePolicy.upsert({
      where: {
        deviceId_websiteId: {
          deviceId,
          websiteId: website.id,
        },
      },
      update: {
        status: PolicyStatus.ALLOWED,
        updatedById: actorId ?? null,
      },
      create: {
        deviceId,
        websiteId: website.id,
        status: PolicyStatus.ALLOWED,
        updatedById: actorId ?? null,
      },
    }),
    prisma.websitePolicyRule.deleteMany({
      where: {
        action: WebsitePolicyAction.BLOCK,
        deviceId,
        domain: normalizedDomain,
        scope: WebsitePolicyScope.DEVICE,
        source: WebsitePolicySource.REQUEST_DENIAL,
      },
    }),
  ]);

  await upsertDeviceWebsiteRule({
    action: WebsitePolicyAction.ALLOW,
    actorId,
    deviceId,
    domain: normalizedDomain,
    source: WebsitePolicySource.REQUEST_APPROVAL,
  });

  const providerResult = await syncAllPhoneFilterDnsRules();

  const changes = await recordPolicyChanges({
    action: DnsPolicyAction.ALLOW_DOMAIN,
    deviceId,
    domain: normalizedDomain,
    providerResult,
    targetId: website.id,
  });

  await logAudit({
    actorId,
    action: "ADGUARD_ALLOW_DOMAIN",
    targetType: "WEBSITE",
    targetId: website.id,
    metadata: {
      deviceCode: device.deviceCode,
      deviceId,
      domain: normalizedDomain,
      provider: providerResult.metadata,
    },
  });

  return { policy, ...changes };
}

export async function blockDomainForDevice(
  deviceId: string,
  domain: string,
  actorId?: string,
) {
  const normalizedDomain = normalizeDomain(domain);
  const [device, website] = await Promise.all([
    prisma.device.findUniqueOrThrow({ where: { id: deviceId } }),
    prisma.website.upsert({
      where: { domain: normalizedDomain },
      update: {},
      create: {
        category: "Website",
        defaultPolicy: DefaultPolicy.BLOCKED,
        description: `${normalizedDomain} website policy.`,
        domain: normalizedDomain,
      },
    }),
  ]);

  const policy = await prisma.deviceWebsitePolicy.upsert({
    where: {
      deviceId_websiteId: {
        deviceId,
        websiteId: website.id,
      },
    },
    update: {
      status: PolicyStatus.BLOCKED,
      updatedById: actorId ?? null,
    },
    create: {
      deviceId,
      websiteId: website.id,
      status: PolicyStatus.BLOCKED,
      updatedById: actorId ?? null,
    },
  });

  await upsertDeviceWebsiteRule({
    action: WebsitePolicyAction.BLOCK,
    actorId,
    deviceId,
    domain: normalizedDomain,
    source: WebsitePolicySource.REQUEST_DENIAL,
  });

  const providerResult = await syncAllPhoneFilterDnsRules();

  const changes = await recordPolicyChanges({
    action: DnsPolicyAction.BLOCK_DOMAIN,
    deviceId,
    domain: normalizedDomain,
    providerResult,
    targetId: website.id,
  });

  await logAudit({
    actorId,
    action: "ADGUARD_BLOCK_DOMAIN",
    targetType: "WEBSITE",
    targetId: website.id,
    metadata: {
      deviceCode: device.deviceCode,
      deviceId,
      domain: normalizedDomain,
      provider: providerResult.metadata,
    },
  });

  return { policy, ...changes };
}

export async function syncDeviceDnsPolicy(deviceId: string, actorId?: string) {
  const providerResult = await syncAllPhoneFilterDnsRules({ deviceId });

  await recordSyncEvents({
    actorId,
    deviceIds: [deviceId],
    providerResult,
    targetType: TargetType.WEBSITE,
  });

  return prisma.dnsPolicyChange.findFirstOrThrow({
    where: {
      action: DnsPolicyAction.SYNC_DNS,
      deviceId,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function syncAllWebsitePolicyRules(actorId?: string) {
  const providerResult = await syncAllPhoneFilterDnsRules();

  await recordSyncEvents({
    actorId,
    providerResult,
    targetType: TargetType.WEBSITE,
  });

  return providerResult;
}

export async function syncAppDomainPolicies(actorId?: string, deviceIds?: string[]) {
  const providerResult = await syncAllPhoneFilterDnsRules();

  await recordSyncEvents({
    actorId,
    deviceIds,
    providerResult,
    targetType: TargetType.APP,
  });

  return providerResult;
}

export async function getQueryLogs(deviceId: string) {
  await ingestRemoteQueryLogForDevice(deviceId).catch(() => undefined);

  return prisma.dnsQuery.findMany({
    where: { deviceId },
    include: {
      device: {
        include: { owner: true },
      },
    },
    orderBy: { timestamp: "desc" },
    take: 100,
  });
}

export async function getBlockedQueries(deviceId: string) {
  await ingestRemoteQueryLogForDevice(deviceId).catch(() => undefined);

  return prisma.dnsQuery.findMany({
    where: {
      deviceId,
      status: DnsStatus.BLOCKED,
    },
    orderBy: { timestamp: "desc" },
    take: 100,
  });
}

export async function getDeviceDnsActivity(
  deviceId: string,
  options: { includeTechnical?: boolean } = {},
) {
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: deviceId },
  });
  const rows: DeviceDnsActivityEntry[] = [];

  if (!isBlockyDnsProvider() && configuredBaseUrl() && device.adguardClientName) {
    const clientName = device.adguardClientName.toLowerCase();
    const remoteEntries = await getQueryLog(300).catch(() => []);

    rows.push(
      ...remoteEntries
        .filter((entry) => queryClient(entry).toLowerCase().includes(clientName))
        .map((entry, index) => {
          const domain = queryDomain(entry);
          const technical = isTechnicalDomain(domain, entry.reason);
          const status = queryLogStatus(entry);

          return {
            blockReason:
              status === "BLOCKED"
                ? classifyBlockedDomain(domain, entry.reason).blockReason
                : undefined,
            clientName: queryClient(entry) || device.adguardClientName || "Unknown",
            domain: domain || "unknown",
            id: `${entry.time ?? "remote"}-${domain}-${index}`,
            reason: entry.reason ?? entry.status ?? null,
            source: "adguard" as const,
            status,
            technical,
            timestamp: entry.time ? new Date(entry.time) : new Date(),
          };
        }),
    );
  }

  await ingestRemoteQueryLogForDevice(deviceId).catch(() => undefined);

  const storedRows = await prisma.dnsQuery.findMany({
    where: { deviceId },
    orderBy: { timestamp: "desc" },
    take: 100,
  });

  rows.push(
    ...storedRows.map((entry) => ({
      blockReason: entry.status === DnsStatus.BLOCKED ? entry.blockReason : undefined,
      clientName: entry.clientName ?? device.adguardClientName ?? "Unknown",
      domain: entry.domain,
      id: entry.id,
      reason: entry.reason,
      source: entry.source === "blocky" ? "blocky" as const : "database" as const,
      status: entry.status,
      technical: isTechnicalDomain(entry.domain, entry.reason),
      timestamp: entry.timestamp,
    })),
  );

  const deduped = new Map<string, DeviceDnsActivityEntry>();

  for (const row of rows) {
    const key = `${row.domain}:${row.clientName}:${row.timestamp.toISOString()}`;
    if (!deduped.has(key)) {
      deduped.set(key, row);
    }
  }

  return [...deduped.values()]
    .filter((row) => options.includeTechnical || !row.technical)
    .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
    .slice(0, 100);
}
