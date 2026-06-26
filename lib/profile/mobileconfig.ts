import type { Device } from "@/generated/prisma/client";
import {
  configuredDnsProviderName,
  deviceScopedDnsDohUrl,
} from "@/lib/dns/provider-config";

type DeviceProfileInput = Pick<Device, "deviceCode" | "deviceName">;
type MdmEnrollmentProfileInput = Pick<
  Device,
  "deviceCode" | "deviceName" | "enrollmentToken"
>;

export type DeviceProfileGeneration = {
  dohUrl: string | null;
  dohClientId: string | null;
  dnsMode: "DOH" | "MANUAL_PLAIN_DNS";
  dnsServerIp: string | null;
  dnsPayloadIncluded: boolean;
  profileIdentifier: string;
  profileName: string;
  profileXml: string;
  publicUrl: string;
  warnings: string[];
};

function xmlEscape(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function profileSafeCode(deviceCode: string) {
  return deviceCode
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function deviceProfileClientId(deviceCode: string) {
  return profileSafeCode(deviceCode);
}

function configuredPublicUrl(deviceCode: string) {
  const rawBaseUrl = process.env.PHONEFILTER_PUBLIC_URL?.trim();

  if (!rawBaseUrl) {
    throw new Error("PHONEFILTER_PUBLIC_URL is required to generate profiles.");
  }

  const url = new URL(rawBaseUrl);
  url.pathname = "/user";
  url.searchParams.set("deviceCode", deviceCode);

  return url.toString();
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

function isLocalDevelopmentHost(hostname: string) {
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") {
    return true;
  }

  const parts = hostname.split(".").map((part) => Number.parseInt(part, 10));

  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) {
    return false;
  }

  const [first, second] = parts;

  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}

function configuredDohUrl() {
  const provider = configuredDnsProviderName();
  const envName = provider === "blocky" ? "BLOCKY_DOH_URL" : "ADGUARD_DOH_URL";
  const rawDohUrl =
    provider === "blocky"
      ? process.env.BLOCKY_DOH_URL?.trim() || ""
      : process.env.ADGUARD_DOH_URL?.trim() || "";
  const warnings: string[] = [];

  if (!rawDohUrl) {
    return { dohUrl: null, warnings };
  }

  if (!rawDohUrl.endsWith("/dns-query")) {
    throw new Error(`${envName} must end with /dns-query.`);
  }

  let url: URL;

  try {
    url = new URL(rawDohUrl);
  } catch {
    throw new Error(`${envName} must be a valid URL.`);
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${envName} must use HTTPS for iOS DNS profiles.`);
  }

  if (url.protocol === "http:") {
    if (process.env.NODE_ENV !== "development") {
      throw new Error(`${envName} must use HTTPS outside local development.`);
    }

    if (!isLocalDevelopmentHost(url.hostname)) {
      throw new Error(
        `HTTP ${envName} is only allowed for local development addresses.`,
      );
    }

    warnings.push("Local HTTP DoH may not work on iOS. Production should use HTTPS.");
  }

  return {
    dohUrl: rawDohUrl,
    warnings,
  };
}

function configuredMicroMdmServerUrl() {
  const rawUrl =
    process.env.MICROMDM_SERVER_URL?.trim() ||
    process.env.MICROMDM_BASE_URL?.trim() ||
    "";

  if (!rawUrl) {
    throw new Error("MICROMDM_SERVER_URL is required to generate MDM enrollment profiles.");
  }

  return rawUrl.replace(/\/+$/, "");
}

function webClipPayload(input: {
  identifier: string;
  url: string;
}) {
  return `<dict>
      ${stringKey("PayloadType", "com.apple.webClip.managed")}
      ${integerKey("PayloadVersion", 1)}
      ${stringKey("PayloadIdentifier", `${input.identifier}.webclip`)}
      ${stringKey("PayloadUUID", crypto.randomUUID())}
      ${stringKey("PayloadDisplayName", "PhoneFilter")}
      ${stringKey("Label", "PhoneFilter")}
      ${stringKey("URL", input.url)}
      ${booleanKey("FullScreen", true)}
      ${booleanKey("IsRemovable", true)}
    </dict>`;
}

function dnsPayload(input: {
  dohUrl: string;
  identifier: string;
}) {
  return `<dict>
      ${stringKey("PayloadType", "com.apple.dnsSettings.managed")}
      ${integerKey("PayloadVersion", 1)}
      ${stringKey("PayloadIdentifier", `${input.identifier}.dns`)}
      ${stringKey("PayloadUUID", crypto.randomUUID())}
      ${stringKey("PayloadDisplayName", "PhoneFilter DNS")}
      <key>DNSSettings</key>
      <dict>
        ${stringKey("DNSProtocol", "HTTPS")}
        ${stringKey("ServerURL", input.dohUrl)}
      </dict>
    </dict>`;
}

export function generateDeviceProfile(
  device: DeviceProfileInput,
): DeviceProfileGeneration {
  const safeDeviceCode = profileSafeCode(device.deviceCode);
  const profileIdentifier = `com.phonefilter.device.${safeDeviceCode}`;
  const profileName = `PhoneFilter - ${device.deviceName}`;
  const publicUrl = configuredPublicUrl(device.deviceCode);
  const dnsServerIp = process.env.ADGUARD_DNS_SERVER_IP?.trim() || null;
  const { dohUrl, warnings } = configuredDohUrl();
  const scopedDohUrl = dohUrl
    ? configuredDnsProviderName() === "blocky"
      ? deviceScopedDnsDohUrl(device.deviceCode)
      : `${dohUrl.replace(/\/+$/, "")}/${encodeURIComponent(device.deviceCode.trim())}`
    : null;
  const payloads = [
    webClipPayload({
      identifier: profileIdentifier,
      url: publicUrl,
    }),
  ];

  if (scopedDohUrl) {
    payloads.push(
      dnsPayload({
        dohUrl: scopedDohUrl,
        identifier: profileIdentifier,
      }),
    );
  }

  const profileXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    ${payloads.join("\n    ")}
  </array>
  ${stringKey("PayloadDisplayName", profileName)}
  ${stringKey("PayloadIdentifier", profileIdentifier)}
  ${stringKey("PayloadOrganization", "PhoneFilter")}
  ${booleanKey("PayloadRemovalDisallowed", false)}
  ${stringKey("PayloadType", "Configuration")}
  ${stringKey("PayloadUUID", crypto.randomUUID())}
  ${integerKey("PayloadVersion", 1)}
</dict>
</plist>
`;

  return {
    dohUrl: scopedDohUrl,
    dohClientId: null,
    dnsMode: dohUrl ? "DOH" : "MANUAL_PLAIN_DNS",
    dnsPayloadIncluded: Boolean(dohUrl),
    dnsServerIp,
    profileIdentifier,
    profileName,
    profileXml,
    publicUrl,
    warnings,
  };
}

export function mobileconfigFilename(deviceCode: string) {
  return `phonefilter-${profileSafeCode(deviceCode) || "device"}.mobileconfig`;
}

export type MdmEnrollmentProfileGeneration = {
  checkInUrl: string | null;
  enrollmentToken: string;
  identityPayloadType: string;
  profileIdentifier: string;
  profileName: string;
  profileXml: string;
  serverUrl: string | null;
  sourceUrl: string;
  topic: string;
  warnings: string[];
};

function requiredMdmTopic() {
  const topic =
    process.env.MICROMDM_TOPIC?.trim() || process.env.MDM_APNS_TOPIC?.trim() || "";

  if (!topic) {
    throw new Error("MICROMDM_TOPIC is required to generate MDM enrollment profiles.");
  }

  return topic;
}

function configuredMicroMdmApiKey() {
  return process.env.MICROMDM_API_KEY?.trim() ?? "";
}

function microMdmAuthHeader(apiKey: string) {
  return `Basic ${Buffer.from(`micromdm:${apiKey}`).toString("base64")}`;
}

function enrollmentProfileUrl() {
  return new URL("/mdm/enroll", configuredMicroMdmServerUrl()).toString();
}

function decodeXmlText(value: string) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
}

function extractStringAfterKey(profileXml: string, key: string) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = profileXml.match(
    new RegExp(
      `<key>\\s*${escapedKey}\\s*</key>\\s*<string>([\\s\\S]*?)</string>`,
    ),
  );

  return match?.[1] ? decodeXmlText(match[1].trim()) : null;
}

function extractAllStringsAfterKey(profileXml: string, key: string) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = profileXml.matchAll(
    new RegExp(
      `<key>\\s*${escapedKey}\\s*</key>\\s*<string>([\\s\\S]*?)</string>`,
      "g",
    ),
  );

  return [...matches]
    .map((match) => (match[1] ? decodeXmlText(match[1].trim()) : null))
    .filter((value): value is string => Boolean(value));
}

function validateMicroMdmEnrollmentProfile(profileXml: string, expectedTopic: string) {
  const payloadTypes = extractAllStringsAfterKey(profileXml, "PayloadType");
  const identityPayloadType = payloadTypes.find(
    (type) =>
      type === "com.apple.security.scep" ||
      type === "com.apple.security.pkcs12",
  );
  const identityCertificateUuid = extractStringAfterKey(
    profileXml,
    "IdentityCertificateUUID",
  );
  const payloadUuids = extractAllStringsAfterKey(profileXml, "PayloadUUID");
  const topic = extractStringAfterKey(profileXml, "Topic");
  const checkInUrl = extractStringAfterKey(profileXml, "CheckInURL");
  const serverUrl = extractStringAfterKey(profileXml, "ServerURL");

  if (!payloadTypes.includes("com.apple.mdm")) {
    throw new Error(
      "MicroMDM enrollment profile is missing the required com.apple.mdm payload.",
    );
  }

  if (!identityPayloadType) {
    throw new Error(
      "MicroMDM enrollment profile is missing a SCEP or PKCS#12 identity payload.",
    );
  }

  if (!identityCertificateUuid) {
    throw new Error(
      "MicroMDM enrollment profile is missing IdentityCertificateUUID on the MDM payload.",
    );
  }

  if (!payloadUuids.includes(identityCertificateUuid)) {
    throw new Error(
      "MicroMDM enrollment profile IdentityCertificateUUID does not match any payload UUID.",
    );
  }

  if (!checkInUrl || !serverUrl) {
    throw new Error(
      "MicroMDM enrollment profile is missing CheckInURL or ServerURL.",
    );
  }

  if (!topic) {
    throw new Error("MicroMDM enrollment profile is missing the APNs Topic.");
  }

  if (topic !== expectedTopic) {
    throw new Error(
      "MicroMDM enrollment profile Topic does not match MICROMDM_TOPIC.",
    );
  }

  return {
    checkInUrl,
    identityPayloadType,
    serverUrl,
    topic,
  };
}

async function fetchMicroMdmEnrollmentProfile(sourceUrl: string) {
  const headers = new Headers({
    Accept: "application/x-apple-aspen-config, application/xml, text/xml, */*",
  });
  let response = await fetch(sourceUrl, {
    cache: "no-store",
    headers,
  });

  if (response.status === 401 || response.status === 403) {
    const apiKey = configuredMicroMdmApiKey();

    if (apiKey) {
      headers.set("Authorization", microMdmAuthHeader(apiKey));
      response = await fetch(sourceUrl, {
        cache: "no-store",
        headers,
      });
    }
  }

  if (!response.ok) {
    throw new Error(
      `MicroMDM enrollment profile request failed with HTTP ${response.status}.`,
    );
  }

  const profileXml = await response.text();

  if (!profileXml.trim()) {
    throw new Error("MicroMDM enrollment profile response was empty.");
  }

  return profileXml;
}

export async function generateMdmEnrollmentProfile(
  device: MdmEnrollmentProfileInput,
): Promise<MdmEnrollmentProfileGeneration> {
  const safeDeviceCode = profileSafeCode(device.deviceCode);
  const profileIdentifier = `com.phonefilter.enrollment.${safeDeviceCode}`;
  const profileName = `PhoneFilter MDM Enrollment - ${device.deviceName}`;
  const topic = requiredMdmTopic();
  const sourceUrl = enrollmentProfileUrl();
  const profileXml = await fetchMicroMdmEnrollmentProfile(sourceUrl);
  const validation = validateMicroMdmEnrollmentProfile(profileXml, topic);

  return {
    checkInUrl: validation.checkInUrl,
    enrollmentToken: device.enrollmentToken,
    identityPayloadType: validation.identityPayloadType,
    profileIdentifier,
    profileName,
    profileXml,
    serverUrl: validation.serverUrl,
    sourceUrl,
    topic: validation.topic,
    warnings: [
      "PhoneFilter stores this MicroMDM enrollment profile against the pending device; enrollment is linked by UDID, serial, or manual selection after installation.",
    ],
  };
}

export function enrollmentMobileconfigFilename(deviceCode: string) {
  return `phonefilter-enroll-${profileSafeCode(deviceCode) || "device"}.mobileconfig`;
}
