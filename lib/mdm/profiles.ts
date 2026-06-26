import type { App, DeviceAppPolicy, PolicyStatus } from "@/generated/prisma/client";
import { deviceScopedDnsDohUrl } from "@/lib/dns/provider-config";
import { deviceProfileClientId } from "@/lib/profile/mobileconfig";

type AppPolicyWithApp = DeviceAppPolicy & { app: App };

function bundleIdsForStatus(
  policies: AppPolicyWithApp[],
  statuses: PolicyStatus[],
) {
  return [
    ...new Set(
      policies
        .filter((policy) => statuses.includes(policy.status))
        .map((policy) => policy.app.bundleId?.trim())
        .filter((bundleId): bundleId is string => Boolean(bundleId)),
    ),
  ].sort((a, b) => a.localeCompare(b));
}

export function generateAppRestrictionState(policies: AppPolicyWithApp[]) {
  const allowedBundleIds = bundleIdsForStatus(policies, ["ALLOWED"]);
  const blockedBundleIds = bundleIdsForStatus(policies, ["BLOCKED", "DENIED"]);

  return {
    allowedBundleIds,
    blockedBundleIds,
    generatedAt: new Date().toISOString(),
    payloadKind: "IOS_SUPERVISED_APP_RESTRICTIONS",
  };
}

export function generateAppRestrictionsProfile(policies: AppPolicyWithApp[]) {
  const state = generateAppRestrictionState(policies);

  return {
    ...state,
    restrictionPayload: {
      allowListedAppBundleIDs: state.allowedBundleIds,
      blockedAppBundleIDs: state.blockedBundleIds,
      payloadType: "com.apple.applicationaccess",
      requiresSupervision: true,
    },
  };
}

function configuredPublicUserUrl(deviceCode: string) {
  const rawBaseUrl = process.env.PHONEFILTER_PUBLIC_URL?.trim();

  if (!rawBaseUrl) {
    throw new Error("PHONEFILTER_PUBLIC_URL is required to push Web Clip profiles.");
  }

  const url = new URL(rawBaseUrl);
  url.pathname = "/user";
  url.searchParams.set("deviceCode", deviceCode);

  return url.toString();
}

export function deviceScopedDohUrl(deviceCode: string) {
  const code = deviceCode.trim();

  if (!code) {
    throw new Error("Device code is required to build the DNS profile URL.");
  }

  return deviceScopedDnsDohUrl(code);
}

function xmlEscape(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeXmlText(value: string) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
}

function escapedRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractProfileString(profileXml: string, key: string) {
  const match = profileXml.match(
    new RegExp(
      `<key>\\s*${escapedRegex(key)}\\s*</key>\\s*<string>([\\s\\S]*?)</string>`,
    ),
  );

  return match?.[1] ? decodeXmlText(match[1].trim()) : null;
}

export function extractAllProfileStrings(profileXml: string, key: string) {
  const matches = profileXml.matchAll(
    new RegExp(
      `<key>\\s*${escapedRegex(key)}\\s*</key>\\s*<string>([\\s\\S]*?)</string>`,
      "g",
    ),
  );

  return [...matches]
    .map((match) => (match[1] ? decodeXmlText(match[1].trim()) : null))
    .filter((value): value is string => Boolean(value));
}

export function extractProfileData(profileXml: string, key: string) {
  const match = profileXml.match(
    new RegExp(
      `<key>\\s*${escapedRegex(key)}\\s*</key>\\s*<data>([\\s\\S]*?)</data>`,
    ),
  );

  return match?.[1]?.replace(/\s+/g, "") || null;
}

export function decodeBase64Utf8(value: string) {
  return Buffer.from(value.replace(/\s+/g, ""), "base64").toString("utf8");
}

export function managedDnsServerUrlFromProfileXml(profileXml: string) {
  return extractProfileString(profileXml, "ServerURL");
}

export function managedDnsSettingsActivationScope() {
  return {
    mdmInstalledAppliesTo: "managed Wi-Fi networks",
    manualInstallAppliesTo: "Wi-Fi and cellular",
    activationProof: "fresh /dns-query traffic in nginx or Blocky logs",
  };
}

export function validateManagedDnsSettingsProfileXml(
  profileXml: string,
  expectedServerUrl?: string | null,
) {
  const errors: string[] = [];
  const payloadTypes = extractAllProfileStrings(profileXml, "PayloadType");
  const dnsProtocol = extractProfileString(profileXml, "DNSProtocol");
  const serverUrl = managedDnsServerUrlFromProfileXml(profileXml);
  const profileIdentifier = extractProfileString(profileXml, "PayloadIdentifier");

  if (!profileXml.includes("<plist") || !profileXml.includes("<dict>")) {
    errors.push("Profile is not a plist configuration profile.");
  }

  if (!payloadTypes.includes("Configuration")) {
    errors.push("Profile shell PayloadType must be Configuration.");
  }

  if (!payloadTypes.includes("com.apple.dnsSettings.managed")) {
    errors.push("Profile is missing com.apple.dnsSettings.managed payload.");
  }

  if (dnsProtocol !== "HTTPS") {
    errors.push("DNSSettings.DNSProtocol must be HTTPS.");
  }

  if (!serverUrl) {
    errors.push("DNSSettings.ServerURL is missing.");
  } else {
    try {
      const url = new URL(serverUrl);

      if (url.protocol !== "https:") {
        errors.push("DNSSettings.ServerURL must use https://.");
      }

      if (!url.pathname.endsWith("/dns-query")) {
        errors.push("DNSSettings.ServerURL must end with /dns-query.");
      }
    } catch {
      errors.push("DNSSettings.ServerURL is not a valid URL.");
    }
  }

  if (expectedServerUrl && serverUrl !== expectedServerUrl) {
    errors.push(`DNSSettings.ServerURL does not match expected URL ${expectedServerUrl}.`);
  }

  return {
    dnsProtocol,
    errors,
    payloadTypes,
    profileIdentifier,
    serverUrl,
    valid: errors.length === 0,
  };
}

export function decodeInstallProfileCommandPayload(commandPayloadBase64: string) {
  const commandXml = decodeBase64Utf8(commandPayloadBase64);
  const profilePayloadBase64 =
    extractProfileData(commandXml, "Payload") ??
    extractProfileString(commandXml, "Payload");
  const profileXml = profilePayloadBase64
    ? decodeBase64Utf8(profilePayloadBase64)
    : commandXml;

  return {
    commandXml,
    profilePayloadBase64,
    profileServerUrl: managedDnsServerUrlFromProfileXml(profileXml),
    profileXml,
  };
}

function stringKey(key: string, value: string) {
  return `<key>${xmlEscape(key)}</key>
      <string>${xmlEscape(value)}</string>`;
}

function integerKey(key: string, value: number) {
  return `<key>${xmlEscape(key)}</key>
      <integer>${value}</integer>`;
}

function booleanKey(key: string, value: boolean) {
  return `<key>${xmlEscape(key)}</key>
      <${value ? "true" : "false"}/>`;
}

function profileShell(input: {
  identifier: string;
  name: string;
  organization?: string;
  payloadXml: string;
}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    ${input.payloadXml}
  </array>
  ${stringKey("PayloadDisplayName", input.name)}
  ${stringKey("PayloadIdentifier", input.identifier)}
  ${stringKey("PayloadOrganization", input.organization ?? "PhoneFilter")}
  ${booleanKey("PayloadRemovalDisallowed", false)}
  ${stringKey("PayloadType", "Configuration")}
  ${stringKey("PayloadUUID", crypto.randomUUID())}
  ${integerKey("PayloadVersion", 1)}
</dict>
</plist>
`;
}

export function generateManagedDnsSettingsPayload(deviceCode: string) {
  return {
    DNSSettings: {
      DNSProtocol: "HTTPS",
      ServerURL: deviceScopedDohUrl(deviceCode),
    },
    PayloadDisplayName: "PhoneFilter DNS",
    PayloadIdentifier: `com.phonefilter.device.${deviceProfileClientId(deviceCode)}.dns`,
    PayloadType: "com.apple.dnsSettings.managed",
    PayloadUUID: crypto.randomUUID(),
    PayloadVersion: 1,
  };
}

export function generateManagedWebClipPayload(deviceCode: string) {
  return {
    FullScreen: true,
    IsRemovable: false,
    Label: "PhoneFilter",
    PayloadDisplayName: "PhoneFilter",
    PayloadIdentifier: `com.phonefilter.device.${deviceProfileClientId(deviceCode)}.webclip`,
    PayloadType: "com.apple.webClip.managed",
    PayloadUUID: crypto.randomUUID(),
    PayloadVersion: 1,
    URL: configuredPublicUserUrl(deviceCode),
  };
}

export function generateManagedDnsSettingsProfile(deviceCode: string) {
  const safeCode = deviceProfileClientId(deviceCode);
  const identifier = `com.phonefilter.device.${safeCode}.managed-dns`;
  const dohUrl = deviceScopedDohUrl(deviceCode);
  const payloadXml = `<dict>
      ${stringKey("PayloadType", "com.apple.dnsSettings.managed")}
      ${integerKey("PayloadVersion", 1)}
      ${stringKey("PayloadIdentifier", `${identifier}.payload`)}
      ${stringKey("PayloadUUID", crypto.randomUUID())}
      ${stringKey("PayloadDisplayName", "PhoneFilter DNS")}
      <key>DNSSettings</key>
      <dict>
        ${stringKey("DNSProtocol", "HTTPS")}
        ${stringKey("ServerURL", dohUrl)}
      </dict>
    </dict>`;

  return {
    dohUrl,
    identifier,
    name: "PhoneFilter DNS",
    profileXml: profileShell({
      identifier,
      name: "PhoneFilter DNS",
      payloadXml,
    }),
  };
}

export function generateManagedWebClipProfile(deviceCode: string) {
  const safeCode = deviceProfileClientId(deviceCode);
  const identifier = `com.phonefilter.device.${safeCode}.managed-webclip`;
  const url = configuredPublicUserUrl(deviceCode);
  const payloadXml = `<dict>
      ${stringKey("PayloadType", "com.apple.webClip.managed")}
      ${integerKey("PayloadVersion", 1)}
      ${stringKey("PayloadIdentifier", `${identifier}.payload`)}
      ${stringKey("PayloadUUID", crypto.randomUUID())}
      ${stringKey("PayloadDisplayName", "PhoneFilter")}
      ${stringKey("Label", "PhoneFilter")}
      ${stringKey("URL", url)}
      ${booleanKey("FullScreen", true)}
      ${booleanKey("IsRemovable", false)}
    </dict>`;

  return {
    identifier,
    name: "PhoneFilter Web Clip",
    profileXml: profileShell({
      identifier,
      name: "PhoneFilter Web Clip",
      payloadXml,
    }),
    url,
  };
}
