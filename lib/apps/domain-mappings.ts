import { APP_DOMAIN_MAP } from "@/lib/dns/app-domain-map";
import { APP_ICON_MAP } from "@/lib/dns/app-icons";
import { prisma } from "@/lib/prisma";
import { normalizeDomain } from "@/lib/utils";

const appNameAliases: Record<string, string> = {
  max: "HBO Max",
  x: "Twitter",
};

function appKey(name: string) {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function canonicalAppName(name: string) {
  const keyedName = appKey(name);
  const alias = appNameAliases[keyedName];

  if (alias) {
    return alias;
  }

  return (
    Object.keys(APP_DOMAIN_MAP).find((appName) => appKey(appName) === keyedName) ??
    Object.keys(APP_ICON_MAP).find((appName) => appKey(appName) === keyedName) ??
    name
  );
}

export function getDefaultDomainsForAppName(name: string) {
  return APP_DOMAIN_MAP[canonicalAppName(name)] ?? [];
}

export function getDefaultIconForAppName(name: string) {
  return APP_ICON_MAP[canonicalAppName(name)] ?? null;
}

export function localIconPath(input: string | null | undefined, appName: string) {
  const trimmed = input?.trim();

  if (trimmed?.startsWith("/app-icons/")) {
    return trimmed;
  }

  return getDefaultIconForAppName(appName);
}

export async function ensureDefaultAppDomainMappings(appId: string, appName: string) {
  const domains = getDefaultDomainsForAppName(appName);

  if (domains.length === 0) {
    return [];
  }

  await prisma.$transaction(
    domains.map((domain) =>
      prisma.appDomainMapping.upsert({
        where: {
          appId_domain: {
            appId,
            domain: normalizeDomain(domain),
          },
        },
        update: {},
        create: {
          appId,
          domain: normalizeDomain(domain),
        },
      }),
    ),
  );

  return domains;
}

export async function ensureDefaultAppMetadataForAllApps() {
  const apps = await prisma.app.findMany({
    select: {
      iconUrl: true,
      id: true,
      name: true,
    },
  });

  for (const app of apps) {
    const iconUrl = localIconPath(app.iconUrl, app.name);

    if (iconUrl && iconUrl !== app.iconUrl) {
      await prisma.app.update({
        where: { id: app.id },
        data: { iconUrl },
      });
    }

    await ensureDefaultAppDomainMappings(app.id, app.name);
  }
}
