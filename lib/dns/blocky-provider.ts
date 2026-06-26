import { exec } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { isIP } from "node:net";
import { basename, dirname, extname, join, relative } from "node:path";
import { promisify } from "node:util";
import {
  BlockyClientIdentifierMode,
  CategoryEnforcementMode,
  DeviceStatus,
  DnsPolicyAction,
  PolicyAction,
  PolicyChangeStatus,
  TargetType,
  WebsitePolicyAction,
  WebsitePolicyScope,
  WebsitePolicySource,
  DnsStatus,
  DomainBlockReason,
  type Prisma,
} from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import {
  ensureCategoryDomainCache,
  FILTER_CATEGORIES,
  REQUIRED_CATEGORY_KEYS,
} from "@/lib/dns/filter-categories";
import { dnsClientIdForDeviceCode } from "@/lib/dns/provider-config";
import { prisma } from "@/lib/prisma";
import { normalizeDomain } from "@/lib/utils";

const execAsync = promisify(exec);

type BlockySyncResult = {
  configured: boolean;
  configPath?: string;
  devices?: Array<{
    allowDomainPatterns: string[];
    blockDomainPatterns: string[];
    configPath: string;
    deviceCode: string;
    hostname: string;
    logPath: string;
    port: number;
    ruleCount: number;
  }>;
  error?: string;
  provider: "blocky";
  reloadCommand?: string;
  ruleCount: number;
  status: PolicyChangeStatus;
};

export function blockyConfigPath() {
  return process.env.BLOCKY_CONFIG_PATH?.trim() || "/root/Blocky/config.yml";
}

export function blockyReloadCommand() {
  return process.env.BLOCKY_RELOAD_COMMAND?.trim() || "systemctl reload blocky";
}

function blockyDeviceConfigDir() {
  return process.env.BLOCKY_DEVICE_CONFIG_DIR?.trim() || join(dirname(blockyConfigPath()), "devices");
}

function blockyQueryLogDir() {
  return process.env.BLOCKY_QUERY_LOG_DIR?.trim() || "/var/log/blocky";
}

function blockyDevicePortStart() {
  const value = Number(process.env.BLOCKY_DEVICE_PORT_START ?? 4100);

  return Number.isFinite(value) && value > 0 ? value : 4100;
}

function blockyDeviceHostnameSuffix() {
  const configured = process.env.BLOCKY_DEVICE_DOH_DOMAIN?.trim();

  if (configured) {
    return configured.replace(/^\.+|\.+$/g, "").toLowerCase();
  }

  const dohUrl = process.env.BLOCKY_DOH_URL?.trim();

  if (!dohUrl) {
    throw new Error("BLOCKY_DOH_URL is required to build device DNS hostnames.");
  }

  return new URL(dohUrl).hostname.toLowerCase();
}

function blockyDeviceHostnameForCode(deviceCode: string) {
  const safeCode = safeDnsHostnameLabel(deviceCode);
  const template = process.env.BLOCKY_DEVICE_HOSTNAME_TEMPLATE?.trim();

  if (template) {
    return template
      .replace(/\{deviceCode\}/g, safeCode)
      .replace(/\{device_code\}/g, safeCode)
      .toLowerCase();
  }

  return `${safeCode}.${blockyDeviceHostnameSuffix()}`;
}

function blockyDeviceConfigPathForCode(deviceCode: string) {
  return join(blockyDeviceConfigDir(), `${safeGroupName(deviceCode)}.yml`);
}

function blockyDeviceLogPathForCode(deviceCode: string) {
  return join(blockyQueryLogDir(), safeGroupName(deviceCode));
}

function blockyServiceNameForCode(deviceCode: string) {
  return `blocky@${safeGroupName(deviceCode)}`;
}

function diagnosticDnsPort(httpPort: number) {
  return httpPort + 10000;
}

function blockyDeviceDohUrlFromHostname(hostname: string) {
  const rawBaseUrl = process.env.BLOCKY_DOH_URL?.trim();

  if (!rawBaseUrl) {
    throw new Error("BLOCKY_DOH_URL is required to build device DNS profile URLs.");
  }

  const url = new URL(rawBaseUrl);
  url.hostname = hostname;
  url.pathname = url.pathname.replace(/\/+$/, "") || "/dns-query";
  url.search = "";
  url.hash = "";

  return url.toString();
}

function yamlScalar(value: string) {
  return JSON.stringify(value);
}

function yamlList(lines: string[], values: string[], indent = "      ") {
  if (values.length === 0) {
    lines.push(`${indent}[]`);
    return;
  }

  for (const value of values) {
    lines.push(`${indent}- ${yamlScalar(value)}`);
  }
}

function yamlInlineDomainSource(lines: string[], domains: string[], indent = "      ") {
  if (domains.length === 0) {
    lines.push(`${indent}[]`);
    return;
  }

  lines.push(`${indent}- |`);
  for (const domain of domains) {
    lines.push(`${indent}  ${domain}`);
  }
}

function uniqueDomains(domains: string[]) {
  return [
    ...new Set(
      domains
        .map((domain) => normalizeDomain(domain))
        .filter((domain) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)),
    ),
  ].sort((a, b) => a.localeCompare(b));
}

function blockyDomainPatterns(domains: string[]) {
  return [
    ...new Set(
      domains.flatMap((domain) =>
        domain.startsWith("*.") ? [domain] : [domain, `*.${domain}`],
      ),
    ),
  ].sort((a, b) => a.localeCompare(b));
}

function jsonStringArray(value: Prisma.JsonValue | null | undefined) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function splitIdentifierInput(value: string) {
  return [
    ...new Set(
      value
        .split(/[\n,]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function isCidr(value: string) {
  const [address, prefix] = value.split("/");

  if (!address || !prefix || !/^\d+$/.test(prefix)) {
    return false;
  }

  const ipVersion = isIP(address);
  const prefixNumber = Number(prefix);

  if (ipVersion === 4) {
    return prefixNumber >= 0 && prefixNumber <= 32;
  }

  if (ipVersion === 6) {
    return prefixNumber >= 0 && prefixNumber <= 128;
  }

  return false;
}

function isBlockyClientName(value: string) {
  return /^[a-zA-Z0-9._*:-]+$/.test(value);
}

export function validateBlockyClientIdentifiers(input: {
  identifiers: string[];
  mode: BlockyClientIdentifierMode;
}) {
  const identifiers = [...new Set(input.identifiers.map((item) => item.trim()).filter(Boolean))];

  if (identifiers.length === 0) {
    return identifiers;
  }

  for (const identifier of identifiers) {
    if (/\s/.test(identifier)) {
      throw new Error(`Blocky client identifier "${identifier}" cannot contain spaces.`);
    }

    if (input.mode === BlockyClientIdentifierMode.CLIENT_LOOKUP) {
      if (!isIP(identifier)) {
        throw new Error(
          `Client lookup mode requires IP addresses. "${identifier}" is not an IP address. Use direct mode for CIDR, hostname, or Blocky client names.`,
        );
      }
      continue;
    }

    if (!isIP(identifier) && !isCidr(identifier) && !isBlockyClientName(identifier)) {
      throw new Error(
        `Direct mode identifier "${identifier}" must be an IP, CIDR, hostname, or Blocky client name.`,
      );
    }
  }

  return identifiers;
}

export function parseBlockyClientIdentifiers(value: FormDataEntryValue | string | null) {
  return splitIdentifierInput(String(value ?? ""));
}

function safeGroupName(value: string) {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9.-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "device"
  );
}

function safeDnsHostnameLabel(value: string) {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "device"
  );
}

function configuredCategoryKeysForPolicy(policyKeys: string[]) {
  return [...new Set([...REQUIRED_CATEGORY_KEYS, ...policyKeys])].filter((key) =>
    FILTER_CATEGORIES.some((category) => category.key === key),
  );
}

async function nextBlockyInstancePort(deviceId: string) {
  const existing = await prisma.device.findUnique({
    where: { id: deviceId },
    select: { blockyInstancePort: true },
  });

  if (existing?.blockyInstancePort) {
    return existing.blockyInstancePort;
  }

  const usedPorts = new Set(
    (
      await prisma.device.findMany({
        where: { blockyInstancePort: { not: null } },
        select: { blockyInstancePort: true },
      })
    )
      .map((device) => device.blockyInstancePort)
      .filter((port): port is number => typeof port === "number"),
  );
  let port = blockyDevicePortStart();

  while (usedPorts.has(port)) {
    port += 1;
  }

  return port;
}

async function ensureBlockyInstanceForDevice(input: {
  deviceCode: string;
  deviceId: string;
}) {
  const hostname = blockyDeviceHostnameForCode(input.deviceCode);
  const configPath = blockyDeviceConfigPathForCode(input.deviceCode);
  const logPath = blockyDeviceLogPathForCode(input.deviceCode);
  const port = await nextBlockyInstancePort(input.deviceId);

  await prisma.device.update({
    where: { id: input.deviceId },
    data: {
      blockyInstanceConfigPath: configPath,
      blockyInstanceHostname: hostname,
      blockyInstanceLogPath: logPath,
      blockyInstancePort: port,
    },
  });

  return {
    configPath,
    hostname,
    logPath,
    port,
  };
}

async function categoryDomainPatternsForKeys(categoryKeys: string[]) {
  const byKey = new Map<string, string[]>();

  for (const categoryKey of categoryKeys) {
    const category = FILTER_CATEGORIES.find((item) => item.key === categoryKey);

    if (!category) {
      byKey.set(categoryKey, []);
      continue;
    }

    await ensureCategoryDomainCache(categoryKey);

    const domains = await prisma.categoryDomainCache.findMany({
      where: { categoryName: category.name },
      select: { domain: true },
    });

    byKey.set(
      categoryKey,
      blockyDomainPatterns(domains.map((row) => row.domain)),
    );
  }

  return Object.fromEntries(byKey.entries());
}

async function blockyConfigData(deviceId?: string) {
  const devices = await prisma.device.findMany({
    where: {
      status: { not: DeviceStatus.ARCHIVED },
      ...(deviceId ? { id: deviceId } : {}),
    },
    include: {
      categoryPolicies: {
        include: { category: true },
        where: {
          enabled: true,
          enforcementMode: CategoryEnforcementMode.PER_CLIENT_RULES,
        },
      },
      websitePolicyRules: {
        where: {
          scope: WebsitePolicyScope.DEVICE,
          source: { not: WebsitePolicySource.SYSTEM },
        },
      },
    },
    orderBy: { deviceCode: "asc" },
  });

  const rows = [];

  for (const device of devices) {
    const instance = await ensureBlockyInstanceForDevice({
      deviceCode: device.deviceCode,
      deviceId: device.id,
    });
    const enabledCategoryKeys = configuredCategoryKeysForPolicy(
      device.categoryPolicies.map((policy) => policy.category.key),
    );
    const categoryDomainPatternsByKey =
      await categoryDomainPatternsForKeys(enabledCategoryKeys);
    const allowDomains = uniqueDomains(
      device.websitePolicyRules
        .filter((rule) => rule.action === WebsitePolicyAction.ALLOW)
        .map((rule) => rule.domain),
    );
    const blockDomains = uniqueDomains(
      device.websitePolicyRules
        .filter((rule) => rule.action === WebsitePolicyAction.BLOCK)
        .map((rule) => rule.domain),
    );
    const allowDomainPatterns = blockyDomainPatterns(allowDomains);
    const blockDomainPatterns = blockyDomainPatterns(blockDomains);

    rows.push({
      allowDomains,
      allowDomainPatterns,
      blockDomains,
      blockDomainPatterns,
      blockyClientName:
        device.blockyClientName?.trim() || dnsClientIdForDeviceCode(device.deviceCode),
      clientId: dnsClientIdForDeviceCode(device.deviceCode),
      configPath: instance.configPath,
      deviceCode: device.deviceCode,
      deviceId: device.id,
      categoryDomainPatternsByKey,
      enabledCategoryKeys,
      groupName: safeGroupName(device.deviceCode),
      hostname: instance.hostname,
      logPath: instance.logPath,
      port: instance.port,
    });
  }

  return rows;
}

function blockyDeviceGroups(
  device: Awaited<ReturnType<typeof blockyConfigData>>[number],
  categoryByKey: Map<string, (typeof FILTER_CATEGORIES)[number]>,
) {
  const categoryGroups = device.enabledCategoryKeys
    .map((categoryKey) => ({
      category: categoryByKey.get(categoryKey),
      groupName: `${device.groupName}-${categoryKey}`,
    }))
    .filter(
      (
        value,
      ): value is {
        category: NonNullable<ReturnType<typeof categoryByKey.get>>;
        groupName: string;
      } => Boolean(value.category),
    );
  const manualBlockGroup =
    device.blockDomains.length > 0 ? `${device.groupName}-manual-block` : null;

  return {
    categoryGroups,
    denyGroupNames: [
      ...categoryGroups.map((group) => group.groupName),
      ...(manualBlockGroup ? [manualBlockGroup] : []),
    ],
    manualBlockGroup,
  };
}

function blockyConfigLinesForDevice(
  device: Awaited<ReturnType<typeof blockyConfigData>>[number],
) {
  const categoryByKey = new Map(FILTER_CATEGORIES.map((category) => [category.key, category]));
  const groups = blockyDeviceGroups(device, categoryByKey);
  const lines = [
    "# Generated by PhoneFilter. Manual edits may be overwritten.",
    `# Generated at ${new Date().toISOString()}`,
    `# Device: ${device.deviceCode}`,
    `# Hostname: ${device.hostname}`,
    "upstreams:",
    "  groups:",
    "    default:",
    '      - "1.1.1.1"',
    '      - "1.0.0.1"',
    '      - "9.9.9.9"',
    "ports:",
    `  dns: ${device.port + 10000}`,
    `  http: ${device.port}`,
    "queryLog:",
    "  type: csv-client",
    `  target: ${yamlScalar(device.logPath)}`,
    "  logRetentionDays: 14",
    "  flushInterval: 30s",
    "  fields:",
    "    - clientIP",
    "    - clientName",
    "    - responseReason",
    "    - responseAnswer",
    "    - question",
    "    - duration",
    "blocking:",
    "  loading:",
    "    strategy: fast",
    "  denylists:",
  ];

  if (groups.categoryGroups.length === 0 && device.blockDomains.length === 0) {
    lines.push("    default: []");
  }

  for (const group of groups.categoryGroups) {
    const categoryPatterns =
      device.categoryDomainPatternsByKey[group.category.key] ?? [];

    lines.push(`    ${group.groupName}:`);

    if (categoryPatterns.length > 0) {
      yamlInlineDomainSource(lines, categoryPatterns);
    } else {
      yamlList(lines, group.category.sources);
    }
  }

  if (device.blockDomains.length > 0 && groups.manualBlockGroup) {
    lines.push(`    ${groups.manualBlockGroup}:`);
    yamlInlineDomainSource(lines, device.blockDomainPatterns);
  }

  lines.push("  allowlists:");

  if (device.allowDomains.length === 0 || groups.denyGroupNames.length === 0) {
    lines.push("    default: []");
  }

  for (const groupName of groups.denyGroupNames) {
    if (device.allowDomains.length === 0) {
      break;
    }

    lines.push(`    ${groupName}:`);
    yamlInlineDomainSource(lines, device.allowDomainPatterns);
  }

  lines.push("  clientGroupsBlock:");
  lines.push("    default:");
  yamlList(lines, groups.denyGroupNames, "      ");
  lines.push("");

  return {
    config: lines.join("\n"),
    ruleCount:
      device.allowDomainPatterns.length +
      device.blockDomainPatterns.length +
      device.enabledCategoryKeys.reduce((sourceCount, categoryKey) => {
        const category = categoryByKey.get(categoryKey);

        return sourceCount + (category?.sources.length ?? 0);
      }, 0),
  };
}

export async function generateBlockyDeviceConfig(deviceId: string) {
  const device = (await blockyConfigData(deviceId))[0];

  if (!device) {
    throw new Error("Device not found for Blocky config generation.");
  }

  const generated = blockyConfigLinesForDevice(device);

  return {
    ...generated,
    device,
  };
}

export async function generateBlockyConfig(deviceId?: string) {
  if (deviceId) {
    const generated = await generateBlockyDeviceConfig(deviceId);

    return {
      config: generated.config,
      devices: [generated.device],
      generatedDevices: [
        {
          config: generated.config,
          device: generated.device,
          ruleCount: generated.ruleCount,
        },
      ],
      ruleCount: generated.ruleCount,
    };
  }

  const devices = await blockyConfigData();
  const generatedDevices = devices.map((device) => ({
    device,
    ...blockyConfigLinesForDevice(device),
  }));
  const manifest = [
    "# Generated by PhoneFilter. Per-device Blocky configs are below.",
    `# Generated at ${new Date().toISOString()}`,
    ...generatedDevices.flatMap((item) => [
      `# ${item.device.deviceCode}`,
      `#   host: ${item.device.hostname}`,
      `#   port: ${item.device.port}`,
      `#   config: ${item.device.configPath}`,
      `#   log: ${item.device.logPath}`,
    ]),
    "",
  ].join("\n");

  return {
    config: manifest,
    devices,
    generatedDevices,
    ruleCount: generatedDevices.reduce((count, item) => count + item.ruleCount, 0),
  };
}

function validateGeneratedYaml(config: string) {
  if (!config.trim()) {
    throw new Error("Generated Blocky config is empty.");
  }

  if (config.includes("\t")) {
    throw new Error("Generated Blocky config contains tabs.");
  }

  if (!config.includes("blocking:")) {
    throw new Error("Generated Blocky config is missing blocking configuration.");
  }
}

async function writeBlockyConfig(config: string, configPath: string) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const tempPath = `${configPath}.phonefilter-${process.pid}-${Date.now()}.tmp`;
  const backupPath = `${configPath}.backup-${timestamp}`;
  let hadExistingConfig = false;

  validateGeneratedYaml(config);
  await mkdir(dirname(configPath), { recursive: true });
  await mkdir(blockyQueryLogDir(), { recursive: true });
  await writeFile(tempPath, config, "utf8");

  try {
    await readFile(configPath);
    hadExistingConfig = true;
  } catch {
    hadExistingConfig = false;
  }

  if (hadExistingConfig) {
    await copyFile(configPath, backupPath);
  }

  try {
    await rename(tempPath, configPath);
    return { backupPath: hadExistingConfig ? backupPath : null, configPath };
  } catch (error) {
    if (hadExistingConfig) {
      await copyFile(backupPath, configPath).catch(() => undefined);
    }

    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function resultMetadata(result: BlockySyncResult): Prisma.InputJsonObject {
  return {
    configPath: result.configPath ?? null,
    configured: result.configured,
    error: result.error ?? null,
    provider: result.provider,
    reloadCommand: result.reloadCommand ?? null,
    ruleCount: result.ruleCount,
    devices: result.devices ?? [],
  };
}

async function updateSyncRows(input: {
  actorId?: string;
  deviceId?: string;
  result: BlockySyncResult;
}) {
  const now = new Date();
  const where = input.deviceId ? { deviceId: input.deviceId } : {};
  const metadata = resultMetadata(input.result);

  await prisma.websitePolicyRule.updateMany({
    where,
    data: {
      lastSyncedAt: input.result.status === PolicyChangeStatus.SENT ? now : null,
      syncMessage: input.result.error ?? null,
      syncStatus: input.result.status,
    },
  });
  await prisma.deviceCategoryPolicy.updateMany({
    where: {
      ...where,
      enabled: true,
    },
    data: {
      lastSyncedAt: now,
      syncMessage: input.result.error ?? null,
      syncedToAdGuard: input.result.status === PolicyChangeStatus.SENT,
    },
  });

  const devices = await prisma.device.findMany({
    where: input.deviceId ? { id: input.deviceId } : { status: { not: DeviceStatus.ARCHIVED } },
    select: { id: true },
  });

  for (const device of devices) {
    await prisma.$transaction([
      prisma.dnsPolicyChange.create({
        data: {
          action: DnsPolicyAction.SYNC_DNS,
          deviceId: device.id,
          domain: "*",
          metadata,
          status: input.result.status,
        },
      }),
      prisma.policyChange.create({
        data: {
          action: PolicyAction.SYNC,
          deviceId: device.id,
          metadata,
          status: input.result.status,
          targetId: device.id,
          targetType: TargetType.WEBSITE,
        },
      }),
    ]);
  }

  await logAudit({
    actorId: input.actorId,
    action: "DNS_PROVIDER_SYNC_BLOCKY_CONFIG",
    targetType: "DNS",
    targetId: input.deviceId,
    metadata,
  });
}

export async function ensureBlockyClientForDevice(deviceId: string) {
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: deviceId },
    select: {
      blockyClientIdentifierMode: true,
      blockyClientIdentifiers: true,
      blockyClientName: true,
      blockyInstanceHostname: true,
      blockyInstancePort: true,
      deviceCode: true,
      id: true,
    },
  });
  const clientId = dnsClientIdForDeviceCode(device.deviceCode);
  const clientName = device.blockyClientName?.trim() || clientId;
  const instance = await ensureBlockyInstanceForDevice({
    deviceCode: device.deviceCode,
    deviceId: device.id,
  });

  await prisma.device.update({
    where: { id: device.id },
    data: {
      adguardClientId: clientId,
      adguardClientName: clientId,
      blockyClientName: clientName,
    },
  });

  return {
    clientName,
    configured: true,
    dohUrl: blockyDeviceDohUrlFromHostname(instance.hostname),
    hostname: instance.hostname,
    identifierMode: device.blockyClientIdentifierMode,
    identifiers: [],
    port: instance.port,
    message: "Blocky device hostname and instance mapping are configured.",
  };
}

function reloadCommandForDevice(command: string, device: {
  configPath: string;
  deviceCode: string;
  hostname: string;
  port: number;
}) {
  return command
    .replace(/\{deviceCode\}/g, device.deviceCode)
    .replace(/\{device_code\}/g, safeGroupName(device.deviceCode))
    .replace(/\{configPath\}/g, device.configPath)
    .replace(/\{hostname\}/g, device.hostname)
    .replace(/\{port\}/g, String(device.port));
}

function reloadCommandHasDevicePlaceholders(command: string) {
  return /\{(?:deviceCode|device_code|configPath|hostname|port)\}/.test(command);
}

export async function syncBlockyConfig(input: {
  actorId?: string;
  deviceId?: string;
} = {}) {
  const configPath = input.deviceId
    ? blockyDeviceConfigPathForCode(
        (
          await prisma.device.findUnique({
            where: { id: input.deviceId },
            select: { deviceCode: true },
          })
        )?.deviceCode ?? input.deviceId,
      )
    : blockyDeviceConfigDir();
  const reloadCommand = blockyReloadCommand();
  let generatedDevices: Awaited<ReturnType<typeof generateBlockyConfig>>["generatedDevices"] = [];
  const rebuiltAt = new Date();

  try {
    const generated = await generateBlockyConfig(input.deviceId);
    generatedDevices = generated.generatedDevices;
    const perDeviceReload = reloadCommandHasDevicePlaceholders(reloadCommand);
    const configPaths: string[] = [];

    for (const item of generatedDevices) {
      await mkdir(item.device.logPath, { recursive: true });
      const writeResult = await writeBlockyConfig(item.config, item.device.configPath);
      configPaths.push(writeResult.configPath);
      const validation = await blockyValidationHealth(item.device.configPath);

      if (!validation.ok) {
        throw new Error(
          `Blocky validation failed for ${item.device.configPath}: ${validation.output}`,
        );
      }

      if (perDeviceReload && reloadCommand) {
        await execAsync(reloadCommandForDevice(reloadCommand, item.device));
      }
    }

    if (!perDeviceReload && reloadCommand) {
      await execAsync(reloadCommand);
    }

    const result = {
      configured: true,
      configPath: configPaths.join(", "),
      devices: generatedDevices.map((item) => ({
        allowDomainPatterns: item.device.allowDomainPatterns,
        blockDomainPatterns: item.device.blockDomainPatterns,
        configPath: item.device.configPath,
        deviceCode: item.device.deviceCode,
        hostname: item.device.hostname,
        logPath: item.device.logPath,
        port: item.device.port,
        ruleCount: item.ruleCount,
      })),
      provider: "blocky",
      reloadCommand,
      ruleCount: generated.ruleCount,
      status: PolicyChangeStatus.SENT,
    } satisfies BlockySyncResult;

    await updateSyncRows({ actorId: input.actorId, deviceId: input.deviceId, result });

    for (const item of generatedDevices) {
      const health = await getBlockyDeviceHealth(item.device.deviceId);
      await persistBlockyHealth({
        deviceId: item.device.deviceId,
        health,
        rebuiltAt,
        syncStatus: PolicyChangeStatus.SENT,
      });
    }

    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const result = {
      configured: Boolean(configPath),
      configPath,
      error: message,
      provider: "blocky",
      reloadCommand,
      ruleCount: 0,
      status: PolicyChangeStatus.FAILED,
    } satisfies BlockySyncResult;

    await updateSyncRows({ actorId: input.actorId, deviceId: input.deviceId, result });

    if (generatedDevices.length > 0) {
      for (const item of generatedDevices) {
        const health = await getBlockyDeviceHealth(item.device.deviceId).catch(() => null);

        if (health) {
          await persistBlockyHealth({
            deviceId: item.device.deviceId,
            health,
            rebuiltAt,
            syncError: message,
            syncStatus: PolicyChangeStatus.FAILED,
          });
        }
      }
    } else if (input.deviceId) {
      await prisma.device.update({
        where: { id: input.deviceId },
        data: {
          blockyLastHealthCheckAt: new Date(),
          blockyLastSyncError: message,
          blockyLastSyncStatus: PolicyChangeStatus.FAILED,
        },
      }).catch(() => undefined);
    }

    return result;
  }
}

async function blockyHealthDeviceIds(deviceId?: string) {
  const devices = await prisma.device.findMany({
    where: {
      status: { not: DeviceStatus.ARCHIVED },
      ...(deviceId ? { id: deviceId } : {}),
    },
    orderBy: { deviceCode: "asc" },
    select: { id: true },
  });

  return devices.map((device) => device.id);
}

export async function validateBlockyConfigs(input: {
  actorId?: string;
  deviceId?: string;
} = {}) {
  const deviceIds = await blockyHealthDeviceIds(input.deviceId);
  const results = [];

  for (const deviceId of deviceIds) {
    const health = await getBlockyDeviceHealth(deviceId);

    await persistBlockyHealth({ deviceId, health });
    results.push({ deviceId, health });
  }

  await logAudit({
    actorId: input.actorId,
    action: input.deviceId
      ? "ADMIN_VALIDATE_BLOCKY_CONFIG"
      : "ADMIN_VALIDATE_ALL_BLOCKY_CONFIGS",
    targetId: input.deviceId,
    targetType: input.deviceId ? "DEVICE" : "DNS",
    metadata: {
      checkedCount: results.length,
      failedCount: results.filter((result) => !result.health.configValid).length,
      results,
    },
  });

  return results;
}

export async function restartBlockyInstances(input: {
  actorId?: string;
  deviceId?: string;
} = {}) {
  const devices = await prisma.device.findMany({
    where: {
      status: { not: DeviceStatus.ARCHIVED },
      ...(input.deviceId ? { id: input.deviceId } : {}),
    },
    orderBy: { deviceCode: "asc" },
    select: {
      blockyInstanceConfigPath: true,
      blockyInstanceHostname: true,
      blockyInstancePort: true,
      deviceCode: true,
      id: true,
    },
  });
  const reloadCommand = blockyReloadCommand();
  const perDeviceReload = reloadCommandHasDevicePlaceholders(reloadCommand);
  const commandResults: Array<{
    deviceCode?: string;
    ok: boolean;
    output: string;
  }> = [];

  if (reloadCommand && !perDeviceReload) {
    const result = await runDiagnosticCommand(reloadCommand);
    commandResults.push({ ok: result.ok, output: result.output });
  }

  for (const device of devices) {
    if (reloadCommand && perDeviceReload) {
      const result = await runDiagnosticCommand(
        reloadCommandForDevice(reloadCommand, {
          configPath: device.blockyInstanceConfigPath ??
            blockyDeviceConfigPathForCode(device.deviceCode),
          deviceCode: device.deviceCode,
          hostname: device.blockyInstanceHostname ??
            blockyDeviceHostnameForCode(device.deviceCode),
          port: device.blockyInstancePort ?? blockyDevicePortStart(),
        }),
      );

      commandResults.push({
        deviceCode: device.deviceCode,
        ok: result.ok,
        output: result.output,
      });
    }

    const health = await getBlockyDeviceHealth(device.id);
    await persistBlockyHealth({ deviceId: device.id, health });
  }

  await logAudit({
    actorId: input.actorId,
    action: input.deviceId
      ? "ADMIN_RESTART_BLOCKY_INSTANCE"
      : "ADMIN_RESTART_ALL_BLOCKY_INSTANCES",
    targetId: input.deviceId,
    targetType: input.deviceId ? "DEVICE" : "DNS",
    metadata: {
      commandResults,
      deviceCount: devices.length,
      reloadCommand,
    },
  });

  return {
    commandResults,
    deviceCount: devices.length,
  };
}

export async function validateBlockyDohEndpoints(input: {
  actorId?: string;
  deviceId?: string;
} = {}) {
  const deviceIds = await blockyHealthDeviceIds(input.deviceId);
  const results = [];

  for (const deviceId of deviceIds) {
    const health = await getBlockyDeviceHealth(deviceId);

    await persistBlockyHealth({ deviceId, health });
    results.push({ deviceId, health });
  }

  await logAudit({
    actorId: input.actorId,
    action: input.deviceId
      ? "ADMIN_VALIDATE_BLOCKY_DOH_ENDPOINT"
      : "ADMIN_VALIDATE_ALL_BLOCKY_DOH_ENDPOINTS",
    targetId: input.deviceId,
    targetType: input.deviceId ? "DEVICE" : "DNS",
    metadata: {
      checkedCount: results.length,
      failedCount: results.filter((result) => !result.health.dohHealthy).length,
      results,
    },
  });

  return results;
}

export async function getBlockyFleetHealth() {
  const devices = await prisma.device.findMany({
    where: { status: { not: DeviceStatus.ARCHIVED } },
    include: {
      dnsQueries: {
        orderBy: { timestamp: "desc" },
        take: 1,
        where: { source: "blocky" },
      },
      owner: true,
    },
    orderBy: { deviceCode: "asc" },
  });

  return Promise.all(
    devices.map(async (device) => ({
      device,
      health: await getBlockyDeviceHealth(device.id).catch((error) => ({
        configExists: false,
        configPath: device.blockyInstanceConfigPath,
        configValid: false,
        diagnosticDnsPort: device.blockyInstancePort
          ? diagnosticDnsPort(device.blockyInstancePort)
          : null,
        dnsHealthy: false,
        dnsResult: error instanceof Error ? error.message : String(error),
        dohHealthy: false,
        dohResult: error instanceof Error ? error.message : String(error),
        dohStatus: null,
        hostname: device.blockyInstanceHostname,
        logPath: device.blockyInstanceLogPath,
        port: device.blockyInstancePort,
        providerSyncStatus: device.blockyLastSyncStatus,
        ready: false,
        serviceName: blockyServiceNameForCode(device.deviceCode),
        serviceRunning: false,
        serviceStatus: error instanceof Error ? error.message : String(error),
        validationOutput: error instanceof Error ? error.message : String(error),
        wildcardBlocked: false,
        wildcardDomain: null,
        wildcardResult: error instanceof Error ? error.message : String(error),
      })),
    })),
  );
}

export async function getBlockyDeviceStatus(deviceId: string) {
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: deviceId },
    select: {
      blockyClientName: true,
      deviceCode: true,
    },
  });
  const clientId = dnsClientIdForDeviceCode(device.deviceCode);
  const health = await getBlockyDeviceHealth(deviceId);

  return {
    clientId: device.blockyClientName?.trim() || clientId,
    dohUrl: health.hostname ? blockyDeviceDohUrlFromHostname(health.hostname) : "",
    provider: "blocky" as const,
    ready: health.ready,
    status: health.providerSyncStatus,
  };
}

function shellQuote(value: string) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

async function runDiagnosticCommand(command: string) {
  try {
    const { stdout, stderr } = await execAsync(command, {
      timeout: 12_000,
    });

    return {
      ok: true,
      output: [stdout.trim(), stderr.trim()].filter(Boolean).join("\n"),
    };
  } catch (error) {
    const err = error as Error & { stdout?: string; stderr?: string };

    return {
      ok: false,
      output:
        [err.stdout?.trim(), err.stderr?.trim(), err.message].filter(Boolean).join("\n") ||
        String(error),
    };
  }
}

function latestLogLineForDomain(logs: string, domain: string) {
  return logs
    .split(/\r?\n/)
    .reverse()
    .find((line) => line.toLowerCase().includes(domain.toLowerCase())) ?? null;
}

async function latestBlockyQueryLogLine(logPath: string, domain: string) {
  const files = await recursiveFiles(logPath);
  let latest: { line: string; mtimeMs: number } | null = null;

  for (const filePath of files) {
    const [fileStat, content] = await Promise.all([
      stat(filePath).catch(() => null),
      readFile(filePath, "utf8").catch(() => ""),
    ]);
    const line = latestLogLineForDomain(content, domain);

    if (!line || !fileStat) {
      continue;
    }

    if (!latest || fileStat.mtimeMs > latest.mtimeMs) {
      latest = { line, mtimeMs: fileStat.mtimeMs };
    }
  }

  return latest?.line ?? null;
}

function parseBlockyLogClientInfo(line: string | null) {
  if (!line) {
    return {
      clientIp: null,
      clientNames: null,
    };
  }

  const clientIp =
    line.match(/client_ip=("[^"]+"|\S+)/)?.[1]?.replace(/^"|"$/g, "") ?? null;
  const clientNames =
    line.match(/client_names=("[^"]+"|\S+)/)?.[1]?.replace(/^"|"$/g, "") ?? null;

  return {
    clientIp,
    clientNames,
  };
}

function resultLooksBlocked(output: string) {
  const trimmed = output.trim();

  return (
    /\b0\.0\.0\.0\b/.test(trimmed) ||
    /(^|\s)::(\s|$)/.test(trimmed) ||
    /NXDOMAIN/i.test(trimmed)
  );
}

async function pathExists(path: string | null | undefined) {
  if (!path) {
    return false;
  }

  return Boolean(await stat(path).catch(() => null));
}

async function localDohHealth(port: number | null | undefined) {
  if (!port) {
    return {
      ok: false,
      output: "Blocky HTTP port is not assigned.",
      status: null as number | null,
    };
  }

  try {
    const response = await fetch(`http://127.0.0.1:${port}/dns-query`, {
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    });
    const body = await response.text().catch(() => "");
    const ok = response.status === 400 && body.includes("dns param is missing");

    return {
      ok,
      output: `HTTP ${response.status}${body ? `: ${body.slice(0, 160)}` : ""}`,
      status: response.status,
    };
  } catch (error) {
    return {
      ok: false,
      output: error instanceof Error ? error.message : String(error),
      status: null,
    };
  }
}

async function dnsListenerHealth(port: number | null | undefined) {
  if (!port) {
    return {
      ok: false,
      output: "Blocky DNS test port is not assigned.",
    };
  }

  const result = await runDiagnosticCommand(
    `dig @127.0.0.1 -p ${port} example.com A +short +time=3 +tries=1`,
  );

  return {
    ok: result.ok && /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(result.output),
    output: result.output,
  };
}

async function blockyServiceHealth(deviceCode: string) {
  const serviceName = blockyServiceNameForCode(deviceCode);
  const active = await runDiagnosticCommand(`systemctl is-active ${shellQuote(serviceName)}`);
  const status = await runDiagnosticCommand(
    `systemctl status ${shellQuote(serviceName)} --no-pager -l`,
  );

  return {
    ok: active.ok && active.output.trim() === "active",
    output: status.output || active.output,
    serviceName,
  };
}

async function blockyValidationHealth(configPath: string | null | undefined) {
  if (!configPath) {
    return {
      ok: false,
      output: "Blocky config path is not assigned.",
    };
  }

  if (!(await pathExists(configPath))) {
    return {
      ok: false,
      output: `Config file does not exist: ${configPath}`,
    };
  }

  return runDiagnosticCommand(`blocky validate -c ${shellQuote(configPath)}`);
}

async function wildcardHealth(input: {
  deviceId: string;
  dnsPort: number | null;
}) {
  if (!input.dnsPort) {
    return {
      blocked: false,
      domain: null as string | null,
      output: "Blocky DNS test port is not assigned.",
    };
  }

  const blockedRule = await prisma.websitePolicyRule.findFirst({
    where: {
      action: WebsitePolicyAction.BLOCK,
      deviceId: input.deviceId,
      source: { not: WebsitePolicySource.SYSTEM },
    },
    orderBy: { updatedAt: "desc" },
    select: { domain: true },
  });
  const baseDomain = normalizeDomain(
    blockedRule?.domain?.replace(/^\*\./, "") || "pornhub.com",
  );
  const domain = `randomsubdomain.${baseDomain}`;
  const result = await runDiagnosticCommand(
    `dig @127.0.0.1 -p ${input.dnsPort} ${shellQuote(domain)} A +short +time=3 +tries=1`,
  );

  return {
    blocked: resultLooksBlocked(result.output),
    domain,
    output: result.output,
  };
}

async function persistBlockyHealth(input: {
  deviceId: string;
  health: Awaited<ReturnType<typeof getBlockyDeviceHealth>>;
  rebuiltAt?: Date;
  syncError?: string | null;
  syncStatus?: PolicyChangeStatus;
}) {
  const now = new Date();

  await prisma.device.update({
    where: { id: input.deviceId },
    data: {
      blockyConfigExists: input.health.configExists,
      blockyConfigValid: input.health.configValid,
      blockyDnsHealthy: input.health.dnsHealthy,
      blockyDohHealthy: input.health.dohHealthy,
      blockyLastDnsMessage: input.health.dnsResult || null,
      blockyLastDohMessage: input.health.dohResult || null,
      blockyLastHealthCheckAt: now,
      blockyLastRebuiltAt: input.rebuiltAt,
      blockyLastSyncError: input.syncError ?? null,
      blockyLastSyncedAt:
        input.syncStatus === PolicyChangeStatus.SENT ? now : undefined,
      blockyLastSyncStatus:
        input.syncStatus ?? input.health.providerSyncStatus ?? PolicyChangeStatus.QUEUED,
      blockyLastValidatedAt: now,
      blockyLastValidationMessage: input.health.validationOutput || null,
      blockyLastWildcardTestDomain: input.health.wildcardDomain,
      blockyLastWildcardTestResult: input.health.wildcardResult || null,
      blockyServiceRunning: input.health.serviceRunning,
      blockyWildcardBlocked: input.health.wildcardBlocked,
    },
  });
}

export async function getBlockyDeviceHealth(
  deviceId: string,
  options: { persist?: boolean } = {},
) {
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: deviceId },
    select: {
      blockyInstanceConfigPath: true,
      blockyInstanceHostname: true,
      blockyInstanceLogPath: true,
      blockyInstancePort: true,
      blockyLastSyncStatus: true,
      deviceCode: true,
      dnsPolicyChanges: {
        orderBy: { createdAt: "desc" },
        take: 1,
      },
      id: true,
    },
  });
  const configPath = device.blockyInstanceConfigPath;
  const port = device.blockyInstancePort;
  const dnsPort = port ? diagnosticDnsPort(port) : null;
  const configExists = await pathExists(configPath);
  const [validation, service, doh, dns, wildcard] = await Promise.all([
    blockyValidationHealth(configPath),
    blockyServiceHealth(device.deviceCode),
    localDohHealth(port),
    dnsListenerHealth(dnsPort),
    wildcardHealth({ deviceId, dnsPort }),
  ]);
  const providerSyncStatus =
    device.blockyLastSyncStatus ??
    device.dnsPolicyChanges[0]?.status ??
    PolicyChangeStatus.QUEUED;
  const ready = Boolean(
    configExists &&
      validation.ok &&
      doh.ok &&
      dns.ok &&
      providerSyncStatus === PolicyChangeStatus.SENT,
  );
  const health = {
    configExists,
    configPath,
    configValid: validation.ok,
    diagnosticDnsPort: dnsPort,
    dnsHealthy: dns.ok,
    dnsResult: dns.output,
    dohHealthy: doh.ok,
    dohResult: doh.output,
    dohStatus: doh.status,
    hostname: device.blockyInstanceHostname,
    logPath: device.blockyInstanceLogPath,
    port,
    providerSyncStatus,
    ready,
    serviceName: service.serviceName,
    serviceRunning: service.ok,
    serviceStatus: service.output,
    validationOutput: validation.output,
    wildcardBlocked: wildcard.blocked,
    wildcardDomain: wildcard.domain,
    wildcardResult: wildcard.output,
  };

  if (options.persist) {
    await persistBlockyHealth({ deviceId, health });
  }

  return health;
}

export async function testBlockyResolution(input: {
  deviceId: string;
  domain: string;
}) {
  const domain = normalizeDomain(input.domain);
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: input.deviceId },
    select: {
      blockyClientIdentifiers: true,
      blockyClientName: true,
      deviceCode: true,
      id: true,
    },
  });
  const identifiers = jsonStringArray(device.blockyClientIdentifiers);
  const blockyClientName =
    device.blockyClientName?.trim() || dnsClientIdForDeviceCode(device.deviceCode);
  const generated = await generateBlockyDeviceConfig(device.id);
  const configPath = generated.device.configPath;
  const diagnosticDnsPort = generated.device.port + 10000;
  const storedConfig = await readFile(configPath, "utf8").catch(() => "");
  const serviceName = `blocky@${safeGroupName(device.deviceCode)}`;
  const wildcardDomain = domain.startsWith("*.")
    ? domain.replace(/^\*\./, "phonefilter-wildcard-test.")
    : `phonefilter-wildcard-test.${domain}`;
  const [version, validate, serviceStatus, digShort, digFull, wildcardDigShort, journal] =
    await Promise.all([
      runDiagnosticCommand("blocky version"),
      runDiagnosticCommand(`blocky validate --config ${shellQuote(configPath)}`),
      runDiagnosticCommand(`systemctl status ${shellQuote(serviceName)} --no-pager -l`),
      runDiagnosticCommand(
        `dig @127.0.0.1 -p ${diagnosticDnsPort} ${shellQuote(domain)} +short +time=3 +tries=1`,
      ),
      runDiagnosticCommand(
        `dig @127.0.0.1 -p ${diagnosticDnsPort} ${shellQuote(domain)} +time=3 +tries=1`,
      ),
      runDiagnosticCommand(
        `dig @127.0.0.1 -p ${diagnosticDnsPort} ${shellQuote(wildcardDomain)} +short +time=3 +tries=1`,
      ),
      runDiagnosticCommand(`journalctl -u ${shellQuote(serviceName)} -n 200 --no-pager -l`),
    ]);
  const latestQueryLogLine = await latestBlockyQueryLogLine(
    generated.device.logPath,
    domain,
  ).catch(() => null);
  const latestWildcardQueryLogLine = await latestBlockyQueryLogLine(
    generated.device.logPath,
    wildcardDomain,
  ).catch(() => null);
  const latestLogLine =
    latestQueryLogLine ?? latestLogLineForDomain(journal.output, domain);
  const latestWildcardLogLine =
    latestWildcardQueryLogLine ?? latestLogLineForDomain(journal.output, wildcardDomain);
  const clientInfo = parseBlockyLogClientInfo(latestLogLine);
  const expectedNames = [
    blockyClientName,
    ...identifiers,
    device.deviceCode,
  ].map((value) => value.toLowerCase());
  const observedClientText = [
    clientInfo.clientIp,
    clientInfo.clientNames,
    latestLogLine,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const clientMatched =
    observedClientText.length > 0 &&
    expectedNames.some((value) => observedClientText.includes(value));
  const warnings: string[] = [];

  if (latestLogLine && !clientMatched) {
    warnings.push(
      `The latest log line was not clearly associated with ${generated.device.hostname}. Check Nginx routing and the device instance service.`,
    );
  }

  return {
    blocked: resultLooksBlocked(`${digShort.output}\n${digFull.output}`),
    blockyClientName,
    clientIdentifiers: identifiers,
    clientMatched,
    configPath,
    diagnosticDnsPort,
    digFull: digFull.output,
    digShort: digShort.output,
    domain,
    generatedConfigContainsDeviceCode: generated.config.includes(device.deviceCode),
    generatedConfigContainsDomain: generated.config.includes(domain),
    hostname: generated.device.hostname,
    latestLogLine,
    latestWildcardLogLine,
    logPath: generated.device.logPath,
    port: generated.device.port,
    queryLogClientIp: clientInfo.clientIp,
    queryLogClientNames: clientInfo.clientNames,
    serviceName,
    serviceStatus: serviceStatus.output,
    storedConfigContainsDeviceCode: storedConfig.includes(device.deviceCode),
    storedConfigContainsDomain: storedConfig.includes(domain),
    validateConfig: validate.output,
    validateOk: validate.ok,
    version: version.output,
    warnings,
    wildcardBlocked: resultLooksBlocked(wildcardDigShort.output),
    wildcardDigShort: wildcardDigShort.output,
    wildcardDomain,
  };
}

function parseCsvLine(line: string, delimiter: string) {
  const values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];

    if (char === '"' && inQuotes && next === '"') {
      current += '"';
      index += 1;
      continue;
    }

    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }

    if (char === delimiter && !inQuotes) {
      values.push(current);
      current = "";
      continue;
    }

    current += char;
  }

  values.push(current);

  return values.map((value) => value.trim());
}

function csvDelimiter(header: string) {
  const delimiters = [",", ";", "\t"];

  return delimiters
    .map((delimiter) => ({
      delimiter,
      count: header.split(delimiter).length,
    }))
    .sort((a, b) => b.count - a.count)[0]?.delimiter ?? ",";
}

function normalizeHeader(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function csvRecords(content: string) {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return [];
  }

  const delimiter = csvDelimiter(lines[0]);
  const headers = parseCsvLine(lines[0], delimiter).map(normalizeHeader);

  return lines.slice(1).map((line) => {
    const values = parseCsvLine(line, delimiter);
    const record = new Map<string, string>();

    headers.forEach((header, index) => {
      record.set(header, values[index] ?? "");
    });

    return {
      line,
      record,
    };
  });
}

function recordValue(record: Map<string, string>, names: string[]) {
  for (const name of names.map(normalizeHeader)) {
    const value = record.get(name);

    if (value) {
      return value;
    }
  }

  return "";
}

function blockyQuestionDomain(value: string) {
  const normalized = value
    .trim()
    .replace(/[{}"]/g, " ")
    .split(/\s+/)
    .map((part) => normalizeDomain(part.replace(/\.$/, "")))
    .find((part) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(part));

  return normalized ?? "";
}

function blockyTimestamp(value: string, fallback: Date) {
  const parsed = value ? new Date(value) : null;

  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : fallback;
}

function blockReasonForBlocky(reason: string) {
  const text = reason.toLowerCase();

  if (text.includes("porn") || text.includes("adult") || text.includes("nsfw")) {
    return DomainBlockReason.CATEGORY_ADULT;
  }
  if (text.includes("gambl")) {
    return DomainBlockReason.CATEGORY_GAMBLING;
  }
  if (text.includes("malware")) {
    return DomainBlockReason.MALWARE;
  }
  if (text.includes("phish")) {
    return DomainBlockReason.PHISHING;
  }
  if (text.includes("ads") || text.includes("tracker")) {
    return DomainBlockReason.ADS_TRACKERS;
  }
  if (text.includes("manual") || text.includes("deny")) {
    return DomainBlockReason.ADMIN_DENYLIST;
  }

  return DomainBlockReason.UNKNOWN;
}

function looksTechnicalDomain(domain: string) {
  return (
    /(^|\.)arpa$/i.test(domain) ||
    /(^|\.)local$/i.test(domain) ||
    /(^|\.)lan$/i.test(domain) ||
    domain.includes("_") ||
    domain.includes("metrics") ||
    domain.includes("telemetry") ||
    domain.includes("analytics")
  );
}

async function recursiveFiles(root: string) {
  const output: string[] = [];

  async function walk(current: string) {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);

    for (const entry of entries) {
      const path = join(current, entry.name);

      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.isFile() && (extname(entry.name) === ".csv" || !extname(entry.name))) {
        output.push(path);
      }
    }
  }

  await walk(root);

  return output;
}

type LogDeviceMapping = {
  deviceCode: string;
  deviceId: string;
  hostname?: string | null;
  identifiers: string[];
  logPath?: string | null;
  name?: string | null;
};

function mapBlockyLogToDevice(input: {
  clientIp: string;
  clientName: string;
  filePath: string;
  logRoot: string;
  mappings: LogDeviceMapping[];
}) {
  const relativePath = relative(input.logRoot, input.filePath);
  const firstSegment = relativePath.split(/[\\/]/)[0];
  const fileBase = basename(input.filePath);
  const haystack = [
    firstSegment,
    fileBase,
    input.clientIp,
    input.clientName,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return (
    input.mappings.find((mapping) => {
      const needles = [
        mapping.deviceCode,
        mapping.hostname,
        mapping.name,
        ...(mapping.identifiers ?? []),
      ]
        .filter((item): item is string => Boolean(item))
        .map((item) => item.toLowerCase());

      return needles.some((needle) => needle && haystack.includes(needle));
    }) ?? null
  );
}

function importKeyForBlockyRow(input: {
  deviceId: string;
  domain: string;
  line: string;
  path: string;
  timestamp: Date;
}) {
  return createHash("sha256")
    .update(
      [
        "blocky",
        input.deviceId,
        input.domain,
        input.timestamp.toISOString(),
        input.path,
        input.line,
      ].join("|"),
    )
    .digest("hex");
}

export async function importBlockyQueryLogs(input: {
  actorId?: string;
  deviceId?: string;
} = {}) {
  const logRoot = blockyQueryLogDir();

  await mkdir(logRoot, { recursive: true });
  await blockyConfigData(input.deviceId);

  const devices = await prisma.device.findMany({
    where: {
      status: { not: DeviceStatus.ARCHIVED },
      ...(input.deviceId ? { id: input.deviceId } : {}),
    },
    select: {
      blockyClientIdentifiers: true,
      blockyClientName: true,
      blockyInstanceHostname: true,
      blockyInstanceLogPath: true,
      deviceCode: true,
      id: true,
    },
  });
  const mappings = devices.map((device) => ({
    deviceCode: device.deviceCode,
    deviceId: device.id,
    hostname: device.blockyInstanceHostname,
    identifiers: jsonStringArray(device.blockyClientIdentifiers),
    logPath: device.blockyInstanceLogPath,
    name: device.blockyClientName,
  }));
  const files = await recursiveFiles(logRoot);
  let imported = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const filePath of files) {
    try {
      const fileStat = await stat(filePath);
      const rows = csvRecords(await readFile(filePath, "utf8"));

      for (const row of rows) {
        const clientIp = recordValue(row.record, [
          "clientIP",
          "client_ip",
          "client",
        ]);
        const clientName = recordValue(row.record, [
          "clientName",
          "client_names",
          "clientNames",
        ]);
        const reason = recordValue(row.record, [
          "responseReason",
          "reason",
          "response",
        ]);
        const answer = recordValue(row.record, [
          "responseAnswer",
          "answer",
        ]);
        const question = recordValue(row.record, [
          "question",
          "query",
          "domain",
        ]);
        const timestamp = blockyTimestamp(
          recordValue(row.record, ["timestamp", "time", "requestTime", "requestTs", "date"]),
          fileStat.mtime,
        );
        const domain = blockyQuestionDomain(question);

        if (!domain) {
          skipped += 1;
          continue;
        }

        const mapping = mapBlockyLogToDevice({
          clientIp,
          clientName,
          filePath,
          logRoot,
          mappings,
        });

        if (!mapping) {
          skipped += 1;
          continue;
        }

        const blocked = /block/i.test(reason) || /\b0\.0\.0\.0\b|(^|\s)::(\s|$)/.test(answer);
        const importKey = importKeyForBlockyRow({
          deviceId: mapping.deviceId,
          domain,
          line: row.line,
          path: filePath,
          timestamp,
        });
        const existing = await prisma.dnsQuery.findUnique({
          where: { importKey },
          select: { id: true },
        });

        if (existing) {
          skipped += 1;
          continue;
        }

        const technical = looksTechnicalDomain(domain);

        await prisma.dnsQuery.create({
          data: {
            blockReason: blocked ? blockReasonForBlocky(reason) : DomainBlockReason.UNKNOWN,
            clientName: clientName || clientIp || mapping.hostname || mapping.deviceCode,
            deviceCode: mapping.deviceCode,
            deviceId: mapping.deviceId,
            domain,
            importKey,
            isRequestable: blocked && !technical,
            isUserFacing: !technical,
            reason: reason || answer || "Blocky query log",
            source: "blocky",
            status: blocked ? DnsStatus.BLOCKED : DnsStatus.ALLOWED,
            timestamp,
          },
        });
        imported += 1;
      }
    } catch (error) {
      errors.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const now = new Date();
  await prisma.device.updateMany({
    where: {
      id: { in: devices.map((device) => device.id) },
    },
    data: {
      blockyLogImportError: errors.length ? errors.slice(0, 3).join("\n") : null,
      blockyLogLastImportedAt: now,
    },
  });

  await logAudit({
    actorId: input.actorId,
    action: "BLOCKY_IMPORT_QUERY_LOGS",
    targetId: input.deviceId,
    targetType: "DNS",
    metadata: {
      errors,
      fileCount: files.length,
      imported,
      logRoot,
      skipped,
    },
  });

  return {
    errors,
    fileCount: files.length,
    imported,
    logRoot,
    skipped,
  };
}
