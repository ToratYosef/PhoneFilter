import type { Prisma } from "@/generated/prisma/client";
import {
  allowApp as microAllowApp,
  blockApp as microBlockApp,
  clearPendingCommands as microClearPendingCommands,
  getDeviceStatus as microGetDeviceStatus,
  listPendingCommands as microListPendingCommands,
  pushRestrictions as microPushRestrictions,
  refreshDeviceInfo as microRefreshDeviceInfo,
  syncDevicePolicy as microSyncDevicePolicy,
  testConnection as microTestConnection,
} from "@/lib/mdm/micromdm-provider";

export type MdmProviderConnection = {
  baseUrl?: string;
  checkedAt: string;
  configured: boolean;
  connected: boolean;
  message: string;
  provider: string;
  serverUrl?: string;
};

export type MdmDeviceStatus = {
  appPolicyCount: number;
  commands: Array<{
    commandType: string | null;
    createdAt: Date;
    error: string | null;
    id: string;
    status: string;
    type: string;
    updatedAt: Date;
  }>;
  connection: MdmProviderConnection;
  deviceId: string;
  enrolled: boolean;
  enrollmentStatus: string;
  lastCheckIn: Date | null;
  pendingCommandCount: number;
  provider: string | null;
  serialNumber: string | null;
  supervised: boolean;
  udid: string | null;
};

export type MdmCommandResult = {
  commandId?: string;
  message: string;
  ok: boolean;
  policyChangeId?: string;
  status: string;
};

export type MdmProvider = {
  allowApp(deviceId: string, bundleId: string, actorId?: string): Promise<MdmCommandResult>;
  blockApp(deviceId: string, bundleId: string, actorId?: string): Promise<MdmCommandResult>;
  clearPendingCommands(deviceId: string, actorId?: string): Promise<MdmCommandResult>;
  getDeviceStatus(deviceId: string): Promise<MdmDeviceStatus>;
  listPendingCommands(deviceId: string): Promise<MdmDeviceStatus["commands"]>;
  pushRestrictions(deviceId: string, actorId?: string): Promise<MdmCommandResult>;
  refreshDeviceInfo(deviceId: string, actorId?: string): Promise<MdmCommandResult>;
  syncDevicePolicy(deviceId: string, actorId?: string): Promise<MdmCommandResult>;
  testConnection(): Promise<MdmProviderConnection>;
};

function selectedProvider() {
  return process.env.MDM_PROVIDER?.trim().toLowerCase() || "micromdm";
}

export function getMdmProvider(): MdmProvider {
  const provider = selectedProvider();

  if (provider !== "micromdm") {
    return {
      allowApp: microAllowApp,
      blockApp: microBlockApp,
      clearPendingCommands: microClearPendingCommands,
      getDeviceStatus: microGetDeviceStatus,
      listPendingCommands: microListPendingCommands,
      pushRestrictions: microPushRestrictions,
      refreshDeviceInfo: microRefreshDeviceInfo,
      syncDevicePolicy: microSyncDevicePolicy,
      testConnection: microTestConnection,
    };
  }

  return {
    allowApp: microAllowApp,
    blockApp: microBlockApp,
    clearPendingCommands: microClearPendingCommands,
    getDeviceStatus: microGetDeviceStatus,
    listPendingCommands: microListPendingCommands,
    pushRestrictions: microPushRestrictions,
    refreshDeviceInfo: microRefreshDeviceInfo,
    syncDevicePolicy: microSyncDevicePolicy,
    testConnection: microTestConnection,
  };
}

export async function testConnection() {
  return getMdmProvider().testConnection();
}

export async function getDeviceStatus(deviceId: string) {
  return getMdmProvider().getDeviceStatus(deviceId);
}

export async function syncDevicePolicy(deviceId: string, actorId?: string) {
  return getMdmProvider().syncDevicePolicy(deviceId, actorId);
}

export async function allowApp(deviceId: string, bundleId: string, actorId?: string) {
  return getMdmProvider().allowApp(deviceId, bundleId, actorId);
}

export async function blockApp(deviceId: string, bundleId: string, actorId?: string) {
  return getMdmProvider().blockApp(deviceId, bundleId, actorId);
}

export async function pushRestrictions(deviceId: string, actorId?: string) {
  return getMdmProvider().pushRestrictions(deviceId, actorId);
}

export async function listPendingCommands(deviceId: string) {
  return getMdmProvider().listPendingCommands(deviceId);
}

export async function clearPendingCommands(deviceId: string, actorId?: string) {
  return getMdmProvider().clearPendingCommands(deviceId, actorId);
}

export async function refreshDeviceInfo(deviceId: string, actorId?: string) {
  return getMdmProvider().refreshDeviceInfo(deviceId, actorId);
}

export function jsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
