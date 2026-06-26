import {
  ensureBlockyClientForDevice,
  getBlockyDeviceStatus,
  syncBlockyConfig,
} from "@/lib/dns/blocky-provider";
import {
  ensureDeviceCodeClientForDevice,
  syncAllWebsitePolicyRules,
  syncDeviceDnsPolicy,
} from "@/lib/dns/adguard-provider";
import {
  configuredDnsProviderName,
  deviceScopedDnsDohUrl,
  dnsClientIdForDeviceCode,
  dnsProviderLabel,
  type DnsProviderName,
} from "@/lib/dns/provider-config";
import { PolicyChangeStatus } from "@/generated/prisma/client";

export type DeviceDnsStatus = {
  clientId: string;
  dohUrl: string;
  provider: DnsProviderName;
  ready: boolean;
  status: PolicyChangeStatus;
};

export interface DnsProvider {
  ensureClient(deviceId: string): Promise<unknown>;
  getDeviceStatus(deviceId: string): Promise<DeviceDnsStatus>;
  name: DnsProviderName;
  syncAll(actorId?: string): Promise<unknown>;
  syncDevice(deviceId: string, actorId?: string): Promise<unknown>;
}

const blockyProvider: DnsProvider = {
  ensureClient: ensureBlockyClientForDevice,
  getDeviceStatus: getBlockyDeviceStatus,
  name: "blocky",
  syncAll: (actorId) => syncBlockyConfig({ actorId }),
  syncDevice: (deviceId, actorId) => syncBlockyConfig({ actorId, deviceId }),
};

const adguardProvider: DnsProvider = {
  ensureClient: ensureDeviceCodeClientForDevice,
  getDeviceStatus: async (deviceId) => {
    const result = await ensureDeviceCodeClientForDevice(deviceId);
    return {
      clientId: result.clientName,
      dohUrl: deviceScopedDnsDohUrl(result.clientName),
      provider: "adguard",
      ready: result.configured,
      status: result.configured ? PolicyChangeStatus.SENT : PolicyChangeStatus.QUEUED,
    };
  },
  name: "adguard",
  syncAll: syncAllWebsitePolicyRules,
  syncDevice: syncDeviceDnsPolicy,
};

export function getDnsProvider(): DnsProvider {
  return configuredDnsProviderName() === "adguard" ? adguardProvider : blockyProvider;
}

export function dnsProviderDisplayName() {
  return dnsProviderLabel();
}

export function dnsClientId(deviceCode: string) {
  return dnsClientIdForDeviceCode(deviceCode);
}

export function dnsDeviceDohUrl(deviceCode: string) {
  return deviceScopedDnsDohUrl(deviceCode);
}
