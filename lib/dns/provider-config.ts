export type DnsProviderName = "adguard" | "blocky";

export function configuredDnsProviderName(): DnsProviderName {
  const provider = process.env.DNS_PROVIDER?.trim().toLowerCase();

  return provider === "adguard" ? "adguard" : "blocky";
}

export function isBlockyDnsProvider() {
  return configuredDnsProviderName() === "blocky";
}

export function dnsProviderLabel() {
  return configuredDnsProviderName() === "blocky" ? "Blocky" : "AdGuard Home";
}

export function dnsClientIdForDeviceCode(deviceCode: string) {
  return deviceCode.trim();
}

function safeDnsLabel(value: string) {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "device"
  );
}

function validateDohBaseUrl(url: string, envName: string) {
  if (!url.endsWith("/dns-query")) {
    throw new Error(`${envName} must end with /dns-query.`);
  }

  return url;
}

function configuredDohBaseUrl() {
  if (configuredDnsProviderName() === "blocky") {
    const url = process.env.BLOCKY_DOH_URL?.trim();

    if (!url) {
      throw new Error("BLOCKY_DOH_URL is required to build device DNS profiles.");
    }

    return validateDohBaseUrl(url, "BLOCKY_DOH_URL");
  }

  const url = process.env.ADGUARD_DOH_URL?.trim();

  if (!url) {
    throw new Error("ADGUARD_DOH_URL is required to build device DNS profiles.");
  }

  return validateDohBaseUrl(url, "ADGUARD_DOH_URL");
}

function blockyDeviceHostname(deviceCode: string, baseUrl: string) {
  const safeCode = safeDnsLabel(deviceCode);
  const template = process.env.BLOCKY_DEVICE_HOSTNAME_TEMPLATE?.trim();

  if (template) {
    return template
      .replace(/\{deviceCode\}/g, safeCode)
      .replace(/\{device_code\}/g, safeCode)
      .toLowerCase();
  }

  const domain =
    process.env.BLOCKY_DEVICE_DOH_DOMAIN?.trim().replace(/^\.+|\.+$/g, "") ||
    new URL(baseUrl).hostname;

  return `${safeCode}.${domain.toLowerCase()}`;
}

export function deviceScopedDnsDohUrl(deviceCode: string) {
  const clientId = dnsClientIdForDeviceCode(deviceCode);

  if (!clientId) {
    throw new Error("Device code is required to build the device DNS profile URL.");
  }

  const baseUrl = configuredDohBaseUrl().replace(/\/+$/, "");

  if (configuredDnsProviderName() === "blocky") {
    const url = new URL(baseUrl);
    url.hostname = blockyDeviceHostname(clientId, baseUrl);
    url.search = "";
    url.hash = "";

    return url.toString();
  }

  return `${baseUrl}/${encodeURIComponent(clientId)}`;
}
