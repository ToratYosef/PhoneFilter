import {
  CategoryEnforcementMode,
  DefaultPolicy,
  DnsPolicyAction,
  PolicyChangeStatus,
  PolicyStatus,
  WebsitePolicyAction,
  WebsitePolicyScope,
  WebsitePolicySource,
} from "@/generated/prisma/client";
import { getFilterCategoryForPolicy } from "@/lib/dns/filter-categories";
import { prisma } from "@/lib/prisma";
import { normalizeDomain } from "@/lib/utils";

export async function enableCategoryForDevice(input: {
  categoryKey: string;
  createdById?: string | null;
  deviceId: string;
}) {
  const { blocklistUrls, category, definition } = await getFilterCategoryForPolicy(
    input.categoryKey,
  );

  await prisma.deviceCategoryPolicy.upsert({
    where: {
      deviceId_categoryId: {
        categoryId: category.id,
        deviceId: input.deviceId,
      },
    },
    update: {
      blocklistUrls,
      categoryName: definition.name,
      createdById: input.createdById ?? null,
      enabled: true,
      enforcementMode: CategoryEnforcementMode.PER_CLIENT_RULES,
      lastSyncedAt: null,
      syncMessage: "Queued for background sync.",
      syncedToAdGuard: false,
    },
    create: {
      blocklistUrls,
      categoryId: category.id,
      categoryName: definition.name,
      createdById: input.createdById ?? null,
      deviceId: input.deviceId,
      enabled: true,
      enforcementMode: CategoryEnforcementMode.PER_CLIENT_RULES,
      lastSyncedAt: null,
      syncMessage: "Queued for background sync.",
      syncedToAdGuard: false,
    },
  });
}

export async function saveSetupWebsiteRule(input: {
  action: WebsitePolicyAction;
  actorId?: string | null;
  deviceId: string;
  domain: string;
}) {
  const domain = normalizeDomain(input.domain);

  if (!domain) {
    return null;
  }

  const website = await prisma.website.upsert({
    where: { domain },
    update: {},
    create: {
      category: "Website",
      defaultPolicy: DefaultPolicy.BLOCKED,
      description: `${domain} website policy.`,
      domain,
    },
  });
  const status =
    input.action === WebsitePolicyAction.ALLOW
      ? PolicyStatus.ALLOWED
      : PolicyStatus.BLOCKED;
  const source =
    input.action === WebsitePolicyAction.ALLOW
      ? WebsitePolicySource.REQUEST_APPROVAL
      : WebsitePolicySource.REQUEST_DENIAL;
  const dnsAction =
    input.action === WebsitePolicyAction.ALLOW
      ? DnsPolicyAction.ALLOW_DOMAIN
      : DnsPolicyAction.BLOCK_DOMAIN;

  const existingRule = await prisma.websitePolicyRule.findFirst({
    where: {
      action: input.action,
      deviceId: input.deviceId,
      domain,
      scope: WebsitePolicyScope.DEVICE,
      source,
    },
    orderBy: { createdAt: "asc" },
  });

  await prisma.$transaction([
    prisma.deviceWebsitePolicy.upsert({
      where: {
        deviceId_websiteId: {
          deviceId: input.deviceId,
          websiteId: website.id,
        },
      },
      update: {
        status,
        updatedById: input.actorId ?? null,
      },
      create: {
        deviceId: input.deviceId,
        status,
        updatedById: input.actorId ?? null,
        websiteId: website.id,
      },
    }),
    existingRule
      ? prisma.websitePolicyRule.update({
          where: { id: existingRule.id },
          data: {
            createdById: input.actorId ?? null,
            lastSyncedAt: null,
            note: "User setup choice.",
            syncMessage: "Queued for background sync.",
            syncStatus: PolicyChangeStatus.QUEUED,
          },
        })
      : prisma.websitePolicyRule.create({
          data: {
            action: input.action,
            createdById: input.actorId ?? null,
            deviceId: input.deviceId,
            domain,
            note: "User setup choice.",
            scope: WebsitePolicyScope.DEVICE,
            source,
            syncMessage: "Queued for background sync.",
            syncStatus: PolicyChangeStatus.QUEUED,
          },
        }),
    prisma.dnsPolicyChange.create({
      data: {
        action: dnsAction,
        deviceId: input.deviceId,
        domain,
        metadata: {
          queuedBy: "DNS_CONFIG_SYNC",
          source: "user_setup",
        },
        status: PolicyChangeStatus.QUEUED,
      },
    }),
  ]);

  return website;
}
