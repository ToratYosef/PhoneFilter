import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  DeviceSetupStatus,
  MdmCommandStatus,
  MdmCommandType,
  MdmEnrollmentStatus,
  PolicyAction,
  PolicyChangeStatus,
  TargetType,
  type Prisma,
} from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { shouldPreserveCompletedSetup } from "@/lib/device-setup-status";
import type {
  MdmCommandResult,
  MdmDeviceStatus,
  MdmProviderConnection,
} from "@/lib/mdm/provider";
import {
  decodeBase64Utf8,
  decodeInstallProfileCommandPayload,
  extractProfileString,
  generateManagedDnsSettingsProfile,
  generateManagedWebClipProfile,
  managedDnsSettingsActivationScope,
  managedDnsServerUrlFromProfileXml,
  validateManagedDnsSettingsProfileXml,
} from "@/lib/mdm/profiles";
import { prisma } from "@/lib/prisma";

const execFileAsync = promisify(execFile);

const NOT_IMPLEMENTED =
  "MicroMDM provider connected but this command is not implemented yet.";

type MicroMdmConfig = {
  apiKey: string;
  baseUrl: string;
  provider: string;
  serverUrl: string;
};

function configuredMicroMdm(): MicroMdmConfig {
  const serverUrl = (process.env.MICROMDM_SERVER_URL?.trim() ?? "").replace(
    /\/+$/,
    "",
  );

  return {
    apiKey: process.env.MICROMDM_API_KEY?.trim() ?? "",
    baseUrl: (process.env.MICROMDM_BASE_URL?.trim() || serverUrl).replace(/\/+$/, ""),
    provider: process.env.MDM_PROVIDER?.trim().toLowerCase() || "micromdm",
    serverUrl,
  };
}

function nowIso() {
  return new Date().toISOString();
}

function jsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function responseJson(value: unknown): Prisma.InputJsonValue {
  return jsonInput(value);
}

function basicAuthHeader(apiKey: string) {
  return `Basic ${Buffer.from(`micromdm:${apiKey}`).toString("base64")}`;
}

export async function microMdmApiFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const config = configuredMicroMdm();

  if (!config.baseUrl || !config.apiKey) {
    throw new Error("MicroMDM is not configured.");
  }

  const headers = new Headers(init.headers);
  headers.set("Authorization", basicAuthHeader(config.apiKey));
  headers.set("Accept", "application/json");
  headers.set("X-API-Key", config.apiKey);

  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return fetch(`${config.baseUrl}${path}`, {
    ...init,
    cache: "no-store",
    headers,
  });
}

export async function testConnection(): Promise<MdmProviderConnection> {
  const config = configuredMicroMdm();
  const unsupportedProvider = config.provider !== "micromdm";

  if (unsupportedProvider) {
    return {
      baseUrl: config.baseUrl || undefined,
      checkedAt: nowIso(),
      configured: false,
      connected: false,
      message: `MDM_PROVIDER=${config.provider} is not supported yet. Set MDM_PROVIDER=micromdm.`,
      provider: config.provider,
      serverUrl: config.serverUrl || undefined,
    };
  }

  if (!config.baseUrl || !config.apiKey) {
    return {
      baseUrl: config.baseUrl || undefined,
      checkedAt: nowIso(),
      configured: false,
      connected: false,
      message: "Not configured",
      provider: "micromdm",
      serverUrl: config.serverUrl || undefined,
    };
  }

  for (const path of ["/version", "/v1/devices"]) {
    try {
      const response = await microMdmApiFetch(path);

      if (response.ok) {
        return {
          baseUrl: config.baseUrl,
          checkedAt: nowIso(),
          configured: true,
          connected: true,
          message: `Connected to MicroMDM (${path}).`,
          provider: "micromdm",
          serverUrl: config.serverUrl || undefined,
        };
      }

      if (response.status !== 404) {
        const text = await response.text();

        return {
          baseUrl: config.baseUrl,
          checkedAt: nowIso(),
          configured: true,
          connected: false,
          message: `MicroMDM returned HTTP ${response.status}${text ? `: ${text.slice(0, 180)}` : ""}`,
          provider: "micromdm",
          serverUrl: config.serverUrl || undefined,
        };
      }
    } catch (error) {
      return {
        baseUrl: config.baseUrl,
        checkedAt: nowIso(),
        configured: true,
        connected: false,
        message: error instanceof Error ? error.message : String(error),
        provider: "micromdm",
        serverUrl: config.serverUrl || undefined,
      };
    }
  }

  return {
    baseUrl: config.baseUrl,
    checkedAt: nowIso(),
    configured: true,
    connected: false,
    message: "MicroMDM is configured, but known status endpoints were not found.",
    provider: "micromdm",
    serverUrl: config.serverUrl || undefined,
  };
}

async function createCommand(input: {
  commandUuid?: string;
  commandType: string;
  deviceId: string;
  payload: unknown;
  response?: unknown;
  sentAt?: Date;
  status: MdmCommandStatus;
  type: MdmCommandType;
}) {
  return prisma.mdmCommand.create({
    data: {
      commandType: input.commandType,
      commandUuid: input.commandUuid ?? crypto.randomUUID(),
      deviceId: input.deviceId,
      error:
        input.status === MdmCommandStatus.FAILED ||
        input.status === MdmCommandStatus.ERROR
          ? typeof input.response === "string"
            ? input.response
            : null
          : null,
      payload: jsonInput(input.payload),
      response: input.response ? responseJson(input.response) : undefined,
      status: input.status,
      type: input.type,
      ...(input.sentAt || input.status === MdmCommandStatus.SENT
        ? { sentAt: input.sentAt ?? new Date() }
        : {}),
    },
  });
}

async function createMdmPolicyChange(input: {
  action: PolicyAction;
  actorId?: string;
  appId?: string;
  bundleId?: string;
  commandId?: string;
  deviceId: string;
  message: string;
  status: PolicyChangeStatus;
  targetId: string;
}) {
  const policyChange = await prisma.policyChange.create({
    data: {
      action: input.action,
      deviceId: input.deviceId,
      metadata: {
        appId: input.appId,
        bundleId: input.bundleId,
        commandId: input.commandId,
        engine: "micromdm",
        message: input.message,
        provider: "micromdm",
      },
      status: input.status,
      targetId: input.targetId,
      targetType: TargetType.APP,
    },
  });

  await logAudit({
    actorId: input.actorId,
    action: "MICROMDM_POLICY_CHANGE",
    targetId: input.targetId,
    targetType: "APP",
    metadata: {
      commandId: input.commandId,
      deviceId: input.deviceId,
      message: input.message,
      policyChangeId: policyChange.id,
      status: input.status,
    },
  });

  return policyChange;
}

async function notImplementedAppCommand(input: {
  action: PolicyAction;
  actorId?: string;
  app: { bundleId: string; id: string; name: string };
  commandType: string;
  deviceId: string;
}) {
  const connection = await testConnection();
  const ok = connection.configured && connection.connected;
  const message = ok ? NOT_IMPLEMENTED : connection.message;
  const command = await createCommand({
    commandType: input.commandType,
    deviceId: input.deviceId,
    payload: {
      action: input.action,
      appName: input.app.name,
      bundleId: input.app.bundleId,
      provider: "micromdm",
    },
    response: {
      implemented: false,
      message,
      providerConnected: ok,
    },
    status: ok ? MdmCommandStatus.SENT : MdmCommandStatus.FAILED,
    type: MdmCommandType.APP_RESTRICTIONS,
  });
  const policyChange = await createMdmPolicyChange({
    action: input.action,
    actorId: input.actorId,
    appId: input.app.id,
    bundleId: input.app.bundleId,
    commandId: command.id,
    deviceId: input.deviceId,
    message,
    status: ok ? PolicyChangeStatus.MOCK_SENT : PolicyChangeStatus.FAILED,
    targetId: input.app.id,
  });

  return {
    commandId: command.id,
    message,
    ok,
    policyChangeId: policyChange.id,
    status: ok ? "MOCK_SENT" : "FAILED",
  };
}

export async function allowApp(
  deviceId: string,
  bundleId: string,
  actorId?: string,
): Promise<MdmCommandResult> {
  const app = await prisma.app.findUniqueOrThrow({ where: { bundleId } });

  return notImplementedAppCommand({
    action: PolicyAction.ALLOW,
    actorId,
    app,
    commandType: "ALLOW_APP",
    deviceId,
  });
}

export async function blockApp(
  deviceId: string,
  bundleId: string,
  actorId?: string,
): Promise<MdmCommandResult> {
  const app = await prisma.app.findUniqueOrThrow({ where: { bundleId } });

  return notImplementedAppCommand({
    action: PolicyAction.BLOCK,
    actorId,
    app,
    commandType: "BLOCK_APP",
    deviceId,
  });
}

export async function syncDevicePolicy(
  deviceId: string,
  actorId?: string,
): Promise<MdmCommandResult> {
  const policies = await prisma.deviceAppPolicy.findMany({
    where: { deviceId },
    include: { app: true },
  });
  const connection = await testConnection();
  const ok = connection.configured && connection.connected;
  const message = ok ? NOT_IMPLEMENTED : connection.message;
  const command = await createCommand({
    commandType: "SYNC_DEVICE_POLICY",
    deviceId,
    payload: {
      allowedBundleIds: policies
        .filter((policy) => policy.status === "ALLOWED")
        .map((policy) => policy.app.bundleId),
      blockedBundleIds: policies
        .filter((policy) => policy.status === "BLOCKED" || policy.status === "DENIED")
        .map((policy) => policy.app.bundleId),
      provider: "micromdm",
    },
    response: { implemented: false, message, providerConnected: ok },
    status: ok ? MdmCommandStatus.SENT : MdmCommandStatus.FAILED,
    type: MdmCommandType.APP_RESTRICTIONS,
  });

  await prisma.policyChange.create({
    data: {
      action: PolicyAction.SYNC,
      deviceId,
      metadata: {
        commandId: command.id,
        message,
        policyCount: policies.length,
        provider: "micromdm",
      },
      status: ok ? PolicyChangeStatus.MOCK_SENT : PolicyChangeStatus.FAILED,
      targetId: deviceId,
      targetType: TargetType.APP,
    },
  });

  await logAudit({
    actorId,
    action: "MICROMDM_SYNC_DEVICE_POLICY",
    targetId: deviceId,
    targetType: "DEVICE",
    metadata: { commandId: command.id, message, policyCount: policies.length },
  });

  return {
    commandId: command.id,
    message,
    ok,
    status: ok ? "MOCK_SENT" : "FAILED",
  };
}

export async function pushRestrictions(
  deviceId: string,
  actorId?: string,
): Promise<MdmCommandResult> {
  const connection = await testConnection();
  const ok = connection.configured && connection.connected;
  const message = ok ? NOT_IMPLEMENTED : connection.message;
  const command = await createCommand({
    commandType: "PUSH_RESTRICTIONS",
    deviceId,
    payload: { provider: "micromdm" },
    response: { implemented: false, message, providerConnected: ok },
    status: ok ? MdmCommandStatus.SENT : MdmCommandStatus.FAILED,
    type: MdmCommandType.PUSH_RESTRICTIONS,
  });

  await logAudit({
    actorId,
    action: "MICROMDM_PUSH_RESTRICTIONS",
    targetId: deviceId,
    targetType: "DEVICE",
    metadata: { commandId: command.id, message },
  });

  return {
    commandId: command.id,
    message,
    ok,
    status: ok ? "MOCK_SENT" : "FAILED",
  };
}

export async function refreshDeviceInfo(
  deviceId: string,
  actorId?: string,
): Promise<MdmCommandResult> {
  const [connection, device] = await Promise.all([
    testConnection(),
    prisma.device.findUniqueOrThrow({ where: { id: deviceId } }),
  ]);
  const udid = device.mdmUdid ?? device.udid;

  if (!connection.configured || !connection.connected) {
    const command = await createCommand({
      commandType: "REFRESH_DEVICE_INFO",
      deviceId,
      payload: { provider: "micromdm" },
      response: { message: connection.message, providerConnected: false },
      status: MdmCommandStatus.FAILED,
      type: MdmCommandType.DEVICE_INFO,
    });

    await logAudit({
      actorId,
      action: "MICROMDM_REFRESH_DEVICE_INFO_FAILED",
      targetId: deviceId,
      targetType: "DEVICE",
      metadata: { commandId: command.id, message: connection.message },
    });

    return {
      commandId: command.id,
      message: connection.message,
      ok: false,
      status: "FAILED",
    };
  }

  if (!udid) {
    const message = "Device is not linked to a MicroMDM UDID yet.";
    const command = await createCommand({
      commandType: "REFRESH_DEVICE_INFO",
      deviceId,
      payload: { provider: "micromdm" },
      response: { message, providerConnected: true },
      status: MdmCommandStatus.FAILED,
      type: MdmCommandType.DEVICE_INFO,
    });

    await logAudit({
      actorId,
      action: "MICROMDM_REFRESH_DEVICE_INFO_FAILED",
      targetId: deviceId,
      targetType: "DEVICE",
      metadata: { commandId: command.id, message },
    });

    return {
      commandId: command.id,
      message,
      ok: false,
      status: "FAILED",
    };
  }

  const [details, queue] = await Promise.all([
    getDeviceDetailsByUdid(udid),
    inspectCommandQueue(udid),
  ]);
  const message = details
    ? `Loaded MicroMDM details for ${udid}. ${queue.message}`
    : `MicroMDM is connected, but no device details were found for ${udid}. ${queue.message}`;
  const command = await createCommand({
    commandType: "REFRESH_DEVICE_INFO",
    deviceId,
    payload: { provider: "micromdm", udid },
    response: {
      details: details?.raw ?? null,
      message,
      queue,
    },
    status: details ? MdmCommandStatus.ACKNOWLEDGED : MdmCommandStatus.FAILED,
    type: MdmCommandType.DEVICE_INFO,
  });

  if (details) {
    await prisma.device.update({
      where: { id: deviceId },
      data: {
        deviceToken: details.deviceToken ?? device.deviceToken,
        lastMdmCheckIn: details.lastCheckIn ?? device.lastMdmCheckIn,
        mdmEnrollmentStatus: MdmEnrollmentStatus.ENROLLED,
        mdmLastCheckIn: details.lastCheckIn ?? device.mdmLastCheckIn,
        mdmProvider: "micromdm",
        mdmPushMagic: details.pushMagic ?? device.mdmPushMagic,
        mdmStatus: MdmEnrollmentStatus.ENROLLED,
        mdmToken: details.deviceToken ?? device.mdmToken,
        mdmTopic: details.mdmTopic ?? device.mdmTopic,
        mdmUdid: details.udid,
        pushMagic: details.pushMagic ?? device.pushMagic,
        serialNumber: details.serialNumber ?? device.serialNumber,
        supervised: details.supervised ?? device.supervised,
        udid: details.udid,
        unlockToken: details.unlockToken ?? device.unlockToken,
      },
    });
  }

  await logAudit({
    actorId,
    action: "MICROMDM_REFRESH_DEVICE_INFO",
    targetId: deviceId,
    targetType: "DEVICE",
    metadata: {
      commandId: command.id,
      message,
      queuedCommandCount: queue.commands.length,
      udid,
    },
  });

  return {
    commandId: command.id,
    message,
    ok: Boolean(details),
    status: details ? "ACKNOWLEDGED" : "FAILED",
  };
}

export async function listPendingCommands(deviceId: string) {
  return prisma.mdmCommand.findMany({
    where: {
      deviceId,
      status: MdmCommandStatus.QUEUED,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function clearPendingCommands(
  deviceId: string,
  actorId?: string,
): Promise<MdmCommandResult> {
  const result = await prisma.mdmCommand.updateMany({
    where: {
      deviceId,
      status: MdmCommandStatus.QUEUED,
    },
    data: {
      error: "Cleared by admin.",
      response: responseJson({ message: "Cleared by admin." }),
      status: MdmCommandStatus.FAILED,
    },
  });
  const command = await createCommand({
    commandType: "CLEAR_PENDING_COMMANDS",
    deviceId,
    payload: { clearedCount: result.count, provider: "micromdm" },
    response: { clearedCount: result.count },
    status: MdmCommandStatus.ACKNOWLEDGED,
    type: MdmCommandType.CLEAR_PENDING,
  });

  await logAudit({
    actorId,
    action: "MICROMDM_CLEAR_PENDING_COMMANDS",
    targetId: deviceId,
    targetType: "DEVICE",
    metadata: { clearedCount: result.count, commandId: command.id },
  });

  return {
    commandId: command.id,
    message: `Cleared ${result.count} pending command${result.count === 1 ? "" : "s"}.`,
    ok: true,
    status: "ACKNOWLEDGED",
  };
}

export type MicroMdmEnrolledDevice = {
  deviceName?: string | null;
  deviceToken?: string | null;
  lastCheckIn?: Date | null;
  mdmTopic?: string | null;
  pushMagic?: string | null;
  raw: unknown;
  serialNumber?: string | null;
  supervised?: boolean;
  udid: string;
  unlockToken?: string | null;
};

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function boolValue(value: unknown) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    return value.toLowerCase() === "true";
  }

  return false;
}

function dateValue(value: unknown) {
  const text = stringValue(value);

  if (!text) {
    return null;
  }

  const date = new Date(text);

  return Number.isNaN(date.getTime()) ? null : date;
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function jsonRecord(value: Prisma.JsonValue | null | undefined) {
  return objectValue(value) ?? {};
}

function mergeResponse(
  current: Prisma.JsonValue | null | undefined,
  patch: Record<string, unknown>,
) {
  return responseJson({
    ...jsonRecord(current),
    ...patch,
  });
}

function remoteCommandUuidFromResponse(parsed: unknown) {
  const body = objectValue(parsed);
  const payload = objectValue(body?.payload);
  const command = objectValue(payload?.command);

  return (
    stringValue(payload?.command_uuid) ??
    stringValue(payload?.commandUuid) ??
    stringValue(payload?.uuid) ??
    stringValue(payload?.CommandUUID) ??
    stringValue(command?.command_uuid) ??
    stringValue(command?.CommandUUID) ??
    stringValue(body?.command_uuid) ??
    stringValue(body?.commandUuid) ??
    stringValue(body?.uuid) ??
    stringValue(body?.CommandUUID)
  );
}

function queuedCommandUuid(raw: unknown) {
  const item = objectValue(raw);

  return (
    stringValue(item?.uuid) ??
    stringValue(item?.command_uuid) ??
    stringValue(item?.commandUuid) ??
    stringValue(item?.CommandUUID)
  );
}

function queuedCommandPayload(raw: unknown) {
  const item = objectValue(raw);

  return stringValue(item?.payload) ?? stringValue(item?.Payload);
}

function queuedCommandUuids(commands: unknown[]) {
  return commands
    .map((command) => queuedCommandUuid(command))
    .filter((uuid): uuid is string => Boolean(uuid));
}

function appleStatusToCommandStatus(status?: string | null) {
  switch (status) {
    case "Acknowledged":
      return MdmCommandStatus.ACKNOWLEDGED;
    case "Error":
    case "CommandFormatError":
      return MdmCommandStatus.FAILED;
    case "NotNow":
      return MdmCommandStatus.SENT;
    default:
      return MdmCommandStatus.SENT;
  }
}

function commandStatusToPolicyStatus(status: MdmCommandStatus) {
  switch (status) {
    case MdmCommandStatus.ACKNOWLEDGED:
      return PolicyChangeStatus.INSTALLED;
    case MdmCommandStatus.FAILED:
    case MdmCommandStatus.ERROR:
      return PolicyChangeStatus.FAILED;
    case MdmCommandStatus.SENT:
      return PolicyChangeStatus.SENT;
    case MdmCommandStatus.QUEUED:
    default:
      return PolicyChangeStatus.QUEUED;
  }
}

function decodedRawPayload(rawPayload?: string | null) {
  if (!rawPayload) {
    return null;
  }

  try {
    return decodeBase64Utf8(rawPayload);
  } catch {
    return null;
  }
}

function mdmErrorMessage(input: {
  rawPayload?: string | null;
  status?: string | null;
}) {
  const decoded = decodedRawPayload(input.rawPayload);

  if (!decoded) {
    return input.status && input.status !== "Acknowledged"
      ? `Device returned ${input.status}.`
      : null;
  }

  const detail =
    extractProfileString(decoded, "LocalizedDescription") ??
    extractProfileString(decoded, "USEnglishDescription") ??
    extractProfileString(decoded, "ErrorDomain");
  const code = decoded.match(
    /<key>\s*ErrorCode\s*<\/key>\s*<integer>([\s\S]*?)<\/integer>/,
  )?.[1]?.trim();

  if (detail && code) {
    return `${detail} (${code})`;
  }

  if (detail) {
    return detail;
  }

  return input.status && input.status !== "Acknowledged"
    ? `Device returned ${input.status}.`
    : null;
}

function normalizeMdmDevice(raw: unknown): MicroMdmEnrolledDevice | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const item = raw as Record<string, unknown>;
  const udid =
    stringValue(item.udid) ??
    stringValue(item.UDID) ??
    stringValue(item.id) ??
    stringValue(item.device_udid);

  if (!udid) {
    return null;
  }

  return {
    deviceName:
      stringValue(item.device_name) ??
      stringValue(item.deviceName) ??
      stringValue(item.name),
    deviceToken:
      stringValue(item.device_token) ??
      stringValue(item.deviceToken) ??
      stringValue(item.token),
    lastCheckIn:
      dateValue(item.last_checkin) ??
      dateValue(item.lastCheckIn) ??
      dateValue(item.last_seen_at) ??
      dateValue(item.updated_at),
    mdmTopic: stringValue(item.topic) ?? stringValue(item.mdm_topic),
    pushMagic:
      stringValue(item.push_magic) ??
      stringValue(item.pushMagic) ??
      stringValue(item.push_magic_token),
    raw,
    serialNumber:
      stringValue(item.serial_number) ??
      stringValue(item.serialNumber) ??
      stringValue(item.serial),
    supervised:
      boolValue(item.supervised) ||
      boolValue(item.is_supervised) ||
      boolValue(item.IsSupervised),
    udid,
    unlockToken:
      stringValue(item.unlock_token) ?? stringValue(item.unlockToken),
  };
}

export async function listEnrolledDevices() {
  try {
    const { stdout } = await execFileAsync("mdmctl", ["get", "devices"], {
      timeout: 10000,
    });

    const lines = stdout.trim().split("\n").slice(1);

    const devices = lines
      .map((line) => {
        const parts = line.trim().split(/\s{2,}/);
        return {
          udid: parts[0],
          serialNumber: parts[1],
          deviceName: null,
          enrollmentStatus: parts[2] === "true",
          lastSeen: parts.slice(3).join(" "),
          raw: line,
          deviceToken: null,
          lastCheckIn: parts.slice(3).join(" ") ? new Date(parts.slice(3).join(" ")) : null,
          pushMagic: null,
          mdmTopic: process.env.MICROMDM_TOPIC ?? null,
          supervised: false,
          unlockToken: null,
        };
      })
      .filter((device) => device.udid);

    return {
      configured: true,
      devices,
      message: `Found ${devices.length} enrolled device${devices.length === 1 ? "" : "s"}.`,
    };
  } catch (error) {
    return {
      configured: false,
      devices: [],
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function getDeviceDetailsByUdid(udid: string) {
  const normalizedUdid = udid.trim();

  if (!normalizedUdid) {
    return null;
  }

  for (const path of [
    `/v1/devices/${encodeURIComponent(normalizedUdid)}`,
    `/devices/${encodeURIComponent(normalizedUdid)}`,
  ]) {
    try {
      const response = await microMdmApiFetch(path);

      if (!response.ok) {
        continue;
      }

      const body = await response.json().catch(() => null);
      const device =
        normalizeMdmDevice(body) ??
        normalizeMdmDevice((body as { device?: unknown } | null)?.device);

      if (device) {
        return device;
      }
    } catch {
      continue;
    }
  }

  const devices = await listEnrolledDevices();

  return (
    devices.devices.find(
      (device) => device.udid.toLowerCase() === normalizedUdid.toLowerCase(),
    ) ?? null
  );
}

export async function inspectCommandQueue(udid: string) {
  const normalizedUdid = udid.trim();

  if (!normalizedUdid) {
    return {
      configured: Boolean(configuredMicroMdm().baseUrl && configuredMicroMdm().apiKey),
      commands: [] as unknown[],
      message: "UDID is missing.",
      ok: false,
    };
  }

  try {
    const response = await microMdmApiFetch(
      `/v1/commands/${encodeURIComponent(normalizedUdid)}`,
    );

    if (!response.ok) {
      return {
        configured: true,
        commands: [] as unknown[],
        message: `MicroMDM command queue returned HTTP ${response.status}.`,
        ok: false,
      };
    }

    const body = await response.json().catch(() => null);
    const commands =
      body && typeof body === "object" && Array.isArray((body as { commands?: unknown[] }).commands)
        ? ((body as { commands: unknown[] }).commands)
        : [];

    return {
      configured: true,
      commands,
      message: `Found ${commands.length} queued command${commands.length === 1 ? "" : "s"}.`,
      ok: true,
    };
  } catch (error) {
    return {
      configured: true,
      commands: [] as unknown[],
      message: error instanceof Error ? error.message : String(error),
      ok: false,
    };
  }
}

async function sendPushNotification(udid: string) {
  const response = await microMdmApiFetch(`/push/${encodeURIComponent(udid)}`, {
    method: "GET",
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `MicroMDM push returned HTTP ${response.status}${body ? `: ${body.slice(0, 180)}` : ""}`,
    );
  }

  return {
    ok: true as const,
    pushedAt: new Date(),
  };
}

function base64Profile(profileXml: string) {
  return Buffer.from(profileXml, "utf8").toString("base64");
}

function profileXmlHash(profileXml: string) {
  return createHash("sha256").update(profileXml, "utf8").digest("hex");
}

async function queueInstallProfileCommand(input: {
  actorId?: string;
  commandType: "PUSH_DNS_PROFILE" | "PUSH_WEB_CLIP";
  deviceId: string;
  profileIdentifier?: string;
  profileName: string;
  profileXml: string;
  serverUrl?: string;
  udid: string;
}) {
  const localCommandUuid = crypto.randomUUID();
  const xmlSha256 = profileXmlHash(input.profileXml);
  const encodedProfile = base64Profile(input.profileXml);
  const profileDiagnostics =
    input.commandType === "PUSH_DNS_PROFILE"
      ? validateManagedDnsSettingsProfileXml(input.profileXml, input.serverUrl)
      : null;
  const activationScope =
    input.commandType === "PUSH_DNS_PROFILE"
      ? managedDnsSettingsActivationScope()
      : null;
  const payload = {
    payload: encodedProfile,
    request_type: "InstallProfile",
    udid: input.udid,
  };

  try {
    if (profileDiagnostics && !profileDiagnostics.valid) {
      throw new Error(
        `DNS Settings profile is invalid: ${profileDiagnostics.errors.join(" ")}`,
      );
    }

    const response = await microMdmApiFetch("/v1/commands", {
      body: JSON.stringify(payload),
      method: "POST",
    });
    const text = await response.text();
    const parsed = text
      ? (() => {
          try {
            return JSON.parse(text) as unknown;
          } catch {
            return { body: text };
          }
        })()
      : null;

    if (!response.ok) {
      throw new Error(
        `MicroMDM InstallProfile returned HTTP ${response.status}${text ? `: ${text.slice(0, 180)}` : ""}`,
      );
    }

    const remoteCommandUuid = remoteCommandUuidFromResponse(parsed);
    const commandUuid = remoteCommandUuid ?? localCommandUuid;
    const queueAfterPost = await inspectCommandQueue(input.udid).catch((error) => ({
      configured: true,
      commands: [] as unknown[],
      message: error instanceof Error ? error.message : String(error),
      ok: false,
    }));
    const queuedAfterPost = queueAfterPost.commands.some(
      (queuedCommand) => queuedCommandUuid(queuedCommand) === commandUuid,
    );

    let pushResult: { ok: true; pushedAt: Date } | { ok: false; error: string } | null =
      null;

    if (process.env.MICROMDM_SEND_PUSH_AFTER_COMMAND === "1") {
      try {
        pushResult = await sendPushNotification(input.udid);
      } catch (error) {
        pushResult = {
          error: error instanceof Error ? error.message : String(error),
          ok: false,
        };
      }
    }

    const command = await createCommand({
      commandType: input.commandType,
      commandUuid,
      deviceId: input.deviceId,
      payload: {
        decodedServerUrl:
          managedDnsServerUrlFromProfileXml(input.profileXml) ?? input.serverUrl ?? null,
        iosActivationScope: activationScope,
        profileBase64: encodedProfile,
        profileIdentifier: input.profileIdentifier ?? null,
        profileName: input.profileName,
        profileXml: input.profileXml,
        profileXmlSha256: xmlSha256,
        profileValidation: profileDiagnostics,
        request: {
          request_type: payload.request_type,
          udid: payload.udid,
        },
        serverUrl: input.serverUrl ?? null,
      },
      response: {
        commandEndpoint: "/v1/commands",
        commandUuid,
        commandUuidSource: remoteCommandUuid ? "micromdm" : "phonefilter-local",
        micromdm: parsed,
        queueAfterPost: {
          commandCount: queueAfterPost.commands.length,
          containsCommandUuid: queuedAfterPost,
          message: queueAfterPost.message,
          queuedCommandUuids: queuedCommandUuids(queueAfterPost.commands),
        },
        pushResult,
        requestType: "InstallProfile",
      },
      sentAt: new Date(),
      status: MdmCommandStatus.QUEUED,
      type: MdmCommandType.INSTALL_PROFILE,
    });

    await logAudit({
      actorId: input.actorId,
      action: `MICROMDM_${input.commandType}_QUEUED`,
      targetId: input.deviceId,
      targetType: "DEVICE",
      metadata: {
        commandId: command.id,
        commandUuid: command.commandUuid,
        commandUuidSource: remoteCommandUuid ? "micromdm" : "phonefilter-local",
        endpoint: "/v1/commands",
        profileIdentifier: input.profileIdentifier ?? null,
        profileName: input.profileName,
        iosActivationScope: activationScope,
        profileValidation: profileDiagnostics,
        profileXmlSha256: xmlSha256,
        queueAfterPost: {
          commandCount: queueAfterPost.commands.length,
          containsCommandUuid: queuedAfterPost,
          message: queueAfterPost.message,
        },
        serverUrl: input.serverUrl ?? null,
        udid: input.udid,
      },
    });

    return {
      command,
      message: `${input.profileName} InstallProfile command queued in MicroMDM.`,
      ok: true as const,
      profileIdentifier: input.profileIdentifier ?? null,
      profileXmlSha256: xmlSha256,
      queued: true,
      serverUrl: input.serverUrl ?? null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const command = await createCommand({
      commandType: input.commandType,
      commandUuid: localCommandUuid,
      deviceId: input.deviceId,
      payload: {
        decodedServerUrl:
          managedDnsServerUrlFromProfileXml(input.profileXml) ?? input.serverUrl ?? null,
        iosActivationScope: activationScope,
        profileBase64: encodedProfile,
        profileIdentifier: input.profileIdentifier ?? null,
        profileName: input.profileName,
        profileXml: input.profileXml,
        profileXmlSha256: xmlSha256,
        profileValidation: profileDiagnostics,
        request: {
          request_type: "InstallProfile",
          udid: input.udid,
        },
        serverUrl: input.serverUrl ?? null,
      },
      response: message,
      status: MdmCommandStatus.FAILED,
      type: MdmCommandType.INSTALL_PROFILE,
    });

    await logAudit({
      actorId: input.actorId,
      action: `MICROMDM_${input.commandType}_FAILED`,
      targetId: input.deviceId,
      targetType: "DEVICE",
      metadata: {
        commandId: command.id,
        commandUuid: command.commandUuid,
        error: message,
        iosActivationScope: activationScope,
        profileIdentifier: input.profileIdentifier ?? null,
        profileName: input.profileName,
        profileValidation: profileDiagnostics,
        profileXmlSha256: xmlSha256,
        serverUrl: input.serverUrl ?? null,
        udid: input.udid,
      },
    });

    return {
      command,
      message,
      ok: false as const,
      profileIdentifier: input.profileIdentifier ?? null,
      profileXmlSha256: xmlSha256,
      queued: false,
      serverUrl: input.serverUrl ?? null,
    };
  }
}

function matchCandidate(
  device: {
    deviceCode: string;
    mdmUdid?: string | null;
    serialNumber?: string | null;
    udid?: string | null;
  },
  candidates: MicroMdmEnrolledDevice[],
) {
  const expected = [
    device.mdmUdid,
    device.udid,
    device.serialNumber,
    device.deviceCode,
  ]
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => value.toLowerCase());

  return (
    candidates.find((candidate) => {
      const values = [
        candidate.udid,
        candidate.serialNumber,
        candidate.deviceName,
      ]
        .filter((value): value is string => Boolean(value?.trim()))
        .map((value) => value.toLowerCase());

      return expected.some((item) => values.includes(item));
    }) ?? null
  );
}

export async function completeEnrollmentSetup(input: {
  actorId?: string;
  candidate?: MicroMdmEnrolledDevice;
  deviceId: string;
}) {
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: input.deviceId },
  });
  const enrolledDevices = input.candidate
    ? { configured: true, devices: [input.candidate], message: "Manual candidate selected." }
    : await listEnrolledDevices();
  const candidate =
    input.candidate ??
    matchCandidate(device, enrolledDevices.devices) ??
    (enrolledDevices.devices.length === 1 ? enrolledDevices.devices[0] : null);

  if (!candidate) {
    if (shouldPreserveCompletedSetup(device)) {
      return {
        candidates: enrolledDevices.devices,
        complete: true,
        matched: true,
        message: "Device is already enrolled and linked.",
      };
    }

    await prisma.device.update({
      where: { id: device.id },
      data: { setupStatus: DeviceSetupStatus.WAITING_FOR_ENROLLMENT },
    });

    return {
      candidates: enrolledDevices.devices,
      complete: false,
      matched: false,
      message:
        enrolledDevices.devices.length > 0
          ? "Waiting for enrollment. Choose a matching MicroMDM device if automatic matching is not possible."
          : enrolledDevices.message,
    };
  }

  await prisma.device.update({
    where: { id: device.id },
    data: {
      deviceToken: candidate.deviceToken ?? device.deviceToken,
      lastMdmCheckIn: candidate.lastCheckIn ?? device.lastMdmCheckIn,
      mdmEnrolled: true,
      mdmEnrollmentStatus: MdmEnrollmentStatus.ENROLLED,
      mdmLastCheckIn: candidate.lastCheckIn ?? device.mdmLastCheckIn,
      mdmProvider: "micromdm",
      mdmPushMagic: candidate.pushMagic ?? device.mdmPushMagic,
      mdmStatus: MdmEnrollmentStatus.ENROLLED,
      mdmToken: candidate.deviceToken ?? device.mdmToken,
      mdmTopic: candidate.mdmTopic ?? device.mdmTopic,
      mdmUdid: candidate.udid,
      pushMagic: candidate.pushMagic ?? device.pushMagic,
      serialNumber: candidate.serialNumber ?? device.serialNumber,
      setupStatus: shouldPreserveCompletedSetup(device)
        ? device.setupStatus
        : DeviceSetupStatus.ENROLLED,
      supervised: candidate.supervised ?? device.supervised,
      udid: candidate.udid,
      unlockToken: candidate.unlockToken ?? device.unlockToken,
    },
  });

  const { getDnsProvider } = await import("@/lib/dns/provider");
  const dnsProvider = getDnsProvider();
  const dnsClient = await dnsProvider.ensureClient(device.id);
  const dnsProfile = generateManagedDnsSettingsProfile(device.deviceCode);
  const webClipProfile = generateManagedWebClipProfile(device.deviceCode);
  const dnsPush = await queueInstallProfileCommand({
    actorId: input.actorId,
    commandType: "PUSH_DNS_PROFILE",
    deviceId: device.id,
    profileIdentifier: dnsProfile.identifier,
    profileName: dnsProfile.name,
    profileXml: dnsProfile.profileXml,
    serverUrl: dnsProfile.dohUrl,
    udid: candidate.udid,
  });
  const webClipPush = await queueInstallProfileCommand({
    actorId: input.actorId,
    commandType: "PUSH_WEB_CLIP",
    deviceId: device.id,
    profileIdentifier: webClipProfile.identifier,
    profileName: webClipProfile.name,
    profileXml: webClipProfile.profileXml,
    udid: candidate.udid,
  });
  const commandQueue = await inspectCommandQueue(candidate.udid);
  const dnsStatus = dnsPush.ok ? PolicyChangeStatus.QUEUED : PolicyChangeStatus.FAILED;
  const webClipStatus = webClipPush.ok
    ? PolicyChangeStatus.QUEUED
    : PolicyChangeStatus.FAILED;
  const managedProfilesQueued =
    Boolean((dnsClient as { configured?: boolean }).configured ?? true) &&
    dnsPush.ok &&
    webClipPush.ok;
  const setupErrors = [
    Boolean((dnsClient as { configured?: boolean }).configured ?? true)
      ? null
      : (dnsClient as { message?: string }).message,
    dnsPush.ok ? null : `DNS profile: ${dnsPush.message}`,
    webClipPush.ok ? null : `Web Clip profile: ${webClipPush.message}`,
  ].filter((message): message is string => Boolean(message));
  const pushedAt = new Date();

  await prisma.device.update({
    where: { id: device.id },
    data: {
      dnsPayloadCommandUuid: dnsPush.command.commandUuid,
      dnsPayloadStatus: dnsStatus,
      lastMdmPush: pushedAt,
      lastMdmPushAt: pushedAt,
      setupError: setupErrors.join(" ") || null,
      setupStatus: managedProfilesQueued
        ? DeviceSetupStatus.MANAGED_PROFILES_PUSHED
        : shouldPreserveCompletedSetup(device)
          ? device.setupStatus
          : DeviceSetupStatus.ERROR,
      webClipCommandUuid: webClipPush.command.commandUuid,
      webClipPayloadStatus: webClipStatus,
    },
  });

  await logAudit({
    actorId: input.actorId,
    action: "ADMIN_COMPLETE_DEVICE_ENROLLMENT_SETUP",
    targetId: device.id,
    targetType: "DEVICE",
    metadata: jsonInput({
      dnsClient,
      dnsProvider: dnsProvider.name,
      commandQueue,
      dnsCommandId: dnsPush.command.id,
      dnsCommandUuid: dnsPush.command.commandUuid,
      dnsProfileIdentifier: dnsProfile.identifier,
      dnsProfileXmlSha256: dnsPush.profileXmlSha256,
      dnsServerUrl: dnsProfile.dohUrl,
      mdmUdid: candidate.udid,
      webClipCommandId: webClipPush.command.id,
      webClipCommandUuid: webClipPush.command.commandUuid,
    }),
  });

  return {
    candidate,
    commandQueue,
    complete: false,
    dnsClient,
    dnsProvider: dnsProvider.name,
    dnsPush,
    matched: true,
    message: managedProfilesQueued
      ? "Device enrolled and managed profiles were queued."
      : "Device enrolled. Some managed setup steps need attention.",
    webClipPush,
  };
}

export async function pushManagedDnsProfile(input: {
  actorId?: string;
  deviceId: string;
}) {
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: input.deviceId },
  });
  const udid = device.mdmUdid ?? device.udid;

  if (!device.mdmEnrolled || !udid) {
    throw new Error("Device must be MDM enrolled and linked to a UDID before DNS can be pushed.");
  }

  const { getDnsProvider } = await import("@/lib/dns/provider");
  const dnsProvider = getDnsProvider();
  const dnsClient = await dnsProvider.ensureClient(device.id);
  const dnsProfile = generateManagedDnsSettingsProfile(device.deviceCode);
  const dnsPush = await queueInstallProfileCommand({
    actorId: input.actorId,
    commandType: "PUSH_DNS_PROFILE",
    deviceId: device.id,
    profileIdentifier: dnsProfile.identifier,
    profileName: dnsProfile.name,
    profileXml: dnsProfile.profileXml,
    serverUrl: dnsProfile.dohUrl,
    udid,
  });
  const pushedAt = new Date();

  await prisma.device.update({
    where: { id: device.id },
    data: {
      dnsPayloadCommandUuid: dnsPush.command.commandUuid,
      dnsPayloadStatus: dnsPush.ok ? PolicyChangeStatus.QUEUED : PolicyChangeStatus.FAILED,
      lastMdmPush: pushedAt,
      lastMdmPushAt: pushedAt,
      setupError: dnsPush.ok && device.setupError?.startsWith("DNS profile:")
        ? null
        : dnsPush.ok
          ? device.setupError
          : `DNS profile: ${dnsPush.message}`,
    },
  });

  await logAudit({
    actorId: input.actorId,
    action: dnsPush.ok
      ? "ADMIN_PUSH_REINSTALL_DNS_PROFILE"
      : "ADMIN_PUSH_REINSTALL_DNS_PROFILE_FAILED",
    targetId: device.id,
    targetType: "DEVICE",
    metadata: jsonInput({
      commandId: dnsPush.command.id,
      commandUuid: dnsPush.command.commandUuid,
      dnsClient,
      dnsProvider: dnsProvider.name,
      profileIdentifier: dnsProfile.identifier,
      profileXmlSha256: dnsPush.profileXmlSha256,
      serverUrl: dnsProfile.dohUrl,
      udid,
    }),
  });

  return {
    command: dnsPush.command,
    dnsClient,
    dnsProvider: dnsProvider.name,
    message: dnsPush.message,
    ok: dnsPush.ok,
    profileIdentifier: dnsProfile.identifier,
    profileXmlSha256: dnsPush.profileXmlSha256,
    serverUrl: dnsProfile.dohUrl,
  };
}

export async function refreshInstallProfileCommandStatuses(input: {
  actorId?: string;
  deviceId: string;
}) {
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: input.deviceId },
  });
  const udid = device.mdmUdid ?? device.udid;

  if (!udid) {
    throw new Error("Device is not linked to a MicroMDM UDID yet.");
  }

  const queue = await inspectCommandQueue(udid);
  const queueUuids = queuedCommandUuids(queue.commands);
  const pendingCommands = await prisma.mdmCommand.findMany({
    where: {
      deviceId: input.deviceId,
      status: { in: [MdmCommandStatus.QUEUED, MdmCommandStatus.SENT] },
      type: MdmCommandType.INSTALL_PROFILE,
    },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  const checkedAt = new Date();
  const updates: Array<{ commandUuid: string; status: MdmCommandStatus }> = [];
  const queueOk = queue.ok === true;

  for (const command of pendingCommands) {
    const stillQueued = queueOk && queueUuids.includes(command.commandUuid);
    const status = queueOk
      ? stillQueued
        ? MdmCommandStatus.QUEUED
        : command.status === MdmCommandStatus.QUEUED
          ? MdmCommandStatus.SENT
          : command.status
      : command.status;

    if (status !== command.status || command.status === MdmCommandStatus.SENT) {
      await prisma.mdmCommand.update({
        where: { id: command.id },
        data: {
          response: mergeResponse(command.response, {
            deliveryDiagnostics: {
              checkedAt: checkedAt.toISOString(),
              inMicroMdmQueue: stillQueued,
              queueInspectionOk: queueOk,
              queueMessage: queue.message,
              queuedCommandUuids: queueUuids,
              udid,
            },
          }),
          sentAt:
            status === MdmCommandStatus.SENT
              ? command.sentAt ?? checkedAt
              : command.sentAt,
          status,
        },
      });
    }

    updates.push({ commandUuid: command.commandUuid, status });
  }

  const latestDnsCommand =
    updates.find((command) =>
      pendingCommands.some(
        (pending) =>
          pending.commandUuid === command.commandUuid &&
          pending.commandType === "PUSH_DNS_PROFILE",
      ),
    ) ?? null;

  if (latestDnsCommand) {
    await prisma.device.update({
      where: { id: input.deviceId },
      data: {
        dnsPayloadStatus: commandStatusToPolicyStatus(latestDnsCommand.status),
      },
    });
  }

  await logAudit({
    actorId: input.actorId,
    action: "ADMIN_REFRESH_MDM_COMMAND_STATUS",
    targetId: input.deviceId,
    targetType: "DEVICE",
    metadata: {
      checkedAt: checkedAt.toISOString(),
      queueInspectionOk: queueOk,
      queueMessage: queue.message,
      queuedCommandUuids: queueUuids,
      udid,
      updates,
    },
  });

  return {
    checkedAt,
    message: `Checked MicroMDM queue for ${udid}. ${queue.message}`,
    queue,
    updates,
  };
}

export async function decodeLatestDnsProfilePayload(input: {
  actorId?: string;
  deviceId: string;
}) {
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: input.deviceId },
    select: {
      deviceCode: true,
      id: true,
      mdmUdid: true,
      udid: true,
    },
  });
  const expectedServerUrl = generateManagedDnsSettingsProfile(device.deviceCode).dohUrl;
  const command = await prisma.mdmCommand.findFirst({
    where: {
      commandType: "PUSH_DNS_PROFILE",
      deviceId: input.deviceId,
      type: MdmCommandType.INSTALL_PROFILE,
    },
    orderBy: { createdAt: "desc" },
  });

  if (!command) {
    throw new Error("No DNS InstallProfile command has been recorded for this device.");
  }

  const payload = jsonRecord(command.payload);
  const localProfileXml =
    stringValue(payload.profileXml) ??
    (stringValue(payload.profileBase64)
      ? decodeBase64Utf8(stringValue(payload.profileBase64) as string)
      : null);
  const localServerUrl = localProfileXml
    ? managedDnsServerUrlFromProfileXml(localProfileXml)
    : null;
  const localValidation = localProfileXml
    ? validateManagedDnsSettingsProfileXml(localProfileXml, expectedServerUrl)
    : null;
  const udid = device.mdmUdid ?? device.udid;
  const queue = udid ? await inspectCommandQueue(udid) : null;
  const queuedCommand =
    queue?.commands.find(
      (candidate) => queuedCommandUuid(candidate) === command.commandUuid,
    ) ?? null;
  const queuedPayload = queuedCommand ? queuedCommandPayload(queuedCommand) : null;
  const decodedQueuedPayload = queuedPayload
    ? decodeInstallProfileCommandPayload(queuedPayload)
    : null;
  const remoteServerUrl = decodedQueuedPayload?.profileServerUrl ?? null;
  const ok =
    localServerUrl === expectedServerUrl &&
    (!remoteServerUrl || remoteServerUrl === expectedServerUrl);
  const diagnostic = {
    commandStatus: command.status,
    commandUuid: command.commandUuid,
    expectedServerUrl,
    localServerUrl,
    localValidation,
    queuedInMicroMdm: Boolean(queuedCommand),
    queueMessage: queue?.message ?? null,
    remoteServerUrl,
    serverUrlMatches: ok,
    udid,
  };

  await logAudit({
    actorId: input.actorId,
    action: "ADMIN_DECODE_DNS_PROFILE_PAYLOAD",
    targetId: input.deviceId,
    targetType: "DEVICE",
    metadata: diagnostic,
  });

  return {
    ...diagnostic,
    message: ok
      ? `Decoded DNS profile ServerURL: ${localServerUrl}.`
      : "Decoded DNS profile ServerURL does not match the expected URL.",
    ok,
  };
}

function webhookEventDate(value: unknown) {
  const date = dateValue(value);

  return date ?? new Date();
}

async function updateDeviceFromCheckin(input: {
  checkinEvent: Record<string, unknown>;
  event: Record<string, unknown>;
}) {
  const udid = stringValue(input.checkinEvent.udid);

  if (!udid) {
    return { deviceId: null, updated: false };
  }

  const rawPayload = stringValue(input.checkinEvent.raw_payload);
  const decoded = decodedRawPayload(rawPayload);
  const pushMagic = decoded ? extractProfileString(decoded, "PushMagic") : null;
  const token = decoded ? extractProfileString(decoded, "Token") : null;
  const topic = decoded ? extractProfileString(decoded, "Topic") : null;
  const serialNumber = decoded ? extractProfileString(decoded, "SerialNumber") : null;
  const checkedAt = webhookEventDate(input.event.created_at);
  const result = await prisma.device.updateMany({
    where: {
      OR: [{ mdmUdid: udid }, { udid }],
    },
    data: {
      deviceToken: token ?? undefined,
      lastMdmCheckIn: checkedAt,
      mdmLastCheckIn: checkedAt,
      mdmToken: token ?? undefined,
      mdmTopic: topic ?? undefined,
      pushMagic: pushMagic ?? undefined,
      mdmPushMagic: pushMagic ?? undefined,
      serialNumber: serialNumber ?? undefined,
    },
  });
  const device = await prisma.device.findFirst({
    where: {
      OR: [{ mdmUdid: udid }, { udid }],
    },
    select: { id: true },
  });

  return { deviceId: device?.id ?? null, updated: result.count > 0 };
}

async function updateCommandFromAcknowledge(input: {
  acknowledgeEvent: Record<string, unknown>;
  event: Record<string, unknown>;
}) {
  const commandUuid = stringValue(input.acknowledgeEvent.command_uuid);
  const udid = stringValue(input.acknowledgeEvent.udid);
  const statusText = stringValue(input.acknowledgeEvent.status);
  const rawPayload = stringValue(input.acknowledgeEvent.raw_payload);
  const status = appleStatusToCommandStatus(statusText);
  const error = mdmErrorMessage({ rawPayload, status: statusText });
  const checkedAt = webhookEventDate(input.event.created_at);

  if (!udid) {
    return { commandId: null, commandUuid, deviceId: null, updated: false };
  }

  await prisma.device.updateMany({
    where: {
      OR: [{ mdmUdid: udid }, { udid }],
    },
    data: {
      lastMdmCheckIn: checkedAt,
      mdmLastCheckIn: checkedAt,
    },
  });

  if (!commandUuid) {
    return { commandId: null, commandUuid: null, deviceId: null, updated: false };
  }

  const command = await prisma.mdmCommand.findUnique({
    where: { commandUuid },
    include: { device: true },
  });

  if (!command) {
    return { commandId: null, commandUuid, deviceId: null, updated: false };
  }

  await prisma.mdmCommand.update({
    where: { id: command.id },
    data: {
      acknowledgedAt:
        status === MdmCommandStatus.ACKNOWLEDGED
          ? checkedAt
          : command.acknowledgedAt,
      error,
      response: mergeResponse(command.response, {
        webhook: {
          commandUuid,
          eventId: stringValue(input.event.event_id),
          rawPayload,
          receivedAt: checkedAt.toISOString(),
          status: statusText,
          topic: stringValue(input.event.topic),
          udid,
        },
      }),
      sentAt: command.sentAt ?? checkedAt,
      status,
    },
  });

  if (command.commandType === "PUSH_DNS_PROFILE") {
    await prisma.device.update({
      where: { id: command.deviceId },
      data: {
        dnsPayloadStatus: commandStatusToPolicyStatus(status),
        setupError:
          status === MdmCommandStatus.FAILED
            ? `DNS profile: ${error ?? `Device returned ${statusText ?? "an error"}.`}`
            : command.device.setupError,
      },
    });
  }

  if (command.commandType === "PUSH_WEB_CLIP") {
    await prisma.device.update({
      where: { id: command.deviceId },
      data: {
        webClipPayloadStatus: commandStatusToPolicyStatus(status),
      },
    });
  }

  return {
    commandId: command.id,
    commandUuid,
    deviceId: command.deviceId,
    status,
    updated: true,
  };
}

export async function recordMicroMdmWebhookEvent(event: unknown) {
  const body = objectValue(event);

  if (!body) {
    throw new Error("MicroMDM webhook event must be a JSON object.");
  }

  const topic = stringValue(body.topic);
  const acknowledgeEvent = objectValue(body.acknowledge_event);
  const checkinEvent = objectValue(body.checkin_event);
  const result = acknowledgeEvent
    ? await updateCommandFromAcknowledge({ acknowledgeEvent, event: body })
    : checkinEvent
      ? await updateDeviceFromCheckin({ checkinEvent, event: body })
      : { deviceId: null, updated: false };
  const resultRecord = result as Record<string, unknown>;

  await logAudit({
    action: "MICROMDM_WEBHOOK_EVENT",
    targetId: result.deviceId,
    targetType: result.deviceId ? "DEVICE" : "MDM",
    metadata: jsonInput({
      commandId: stringValue(resultRecord.commandId),
      commandUuid: stringValue(resultRecord.commandUuid),
      eventId: stringValue(body.event_id),
      rawEvent: body,
      topic,
      updated: result.updated,
    }),
  });

  return {
    ...result,
    topic,
  };
}

export async function getDeviceStatus(deviceId: string): Promise<MdmDeviceStatus> {
  const [device, connection] = await Promise.all([
    prisma.device.findUniqueOrThrow({
      where: { id: deviceId },
      include: {
        _count: {
          select: { appPolicies: true },
        },
        mdmCommands: {
          orderBy: { createdAt: "desc" },
          take: 10,
        },
      },
    }),
    testConnection(),
  ]);

  return {
    appPolicyCount: device._count.appPolicies,
    commands: device.mdmCommands.map((command) => ({
      commandType: command.commandType,
      createdAt: command.createdAt,
      error: command.error,
      id: command.id,
      status: command.status,
      type: command.type,
      updatedAt: command.updatedAt,
    })),
    connection,
    deviceId,
    enrolled: device.mdmEnrolled,
    enrollmentStatus: device.mdmEnrollmentStatus ?? device.mdmStatus,
    lastCheckIn: device.mdmLastCheckIn ?? device.lastMdmCheckIn,
    pendingCommandCount: device.mdmCommands.filter(
      (command) => command.status === MdmCommandStatus.QUEUED,
    ).length,
    provider: device.mdmProvider,
    serialNumber: device.serialNumber,
    supervised: device.supervised,
    udid: device.udid,
  };
}
