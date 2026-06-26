import {
  DefaultPolicy,
  DeviceStatus,
  PolicyAction,
  PolicyChangeStatus,
  PolicyStatus,
  TargetType,
  WebsitePolicyAction,
  WebsitePolicyScope,
  WebsitePolicySource,
} from "@/generated/prisma/client";
import { ensureDefaultAppDomainMappings } from "@/lib/apps/domain-mappings";
import { logAudit } from "@/lib/audit";
import { syncAppDomainPolicies } from "@/lib/dns/adguard-provider";
import { prisma } from "@/lib/prisma";

type AppWithMappings = Awaited<ReturnType<typeof appWithMappingsByBundle>>;
type AppPolicyDnsAction = typeof PolicyAction.ALLOW | typeof PolicyAction.BLOCK;
type AppPolicyDnsScope =
  | typeof WebsitePolicyScope.DEVICE
  | typeof WebsitePolicyScope.USER;

function dnsPolicyStatus(action: PolicyAction) {
  return action === PolicyAction.ALLOW
    ? "Allowed by device DNS rules."
    : "Blocked by device DNS rules.";
}

function appDomainRuleNote(appId: string, appName: string) {
  return `App DNS policy: ${appName} (${appId})`;
}

function appActionToPolicyStatus(action: PolicyAction) {
  return action === PolicyAction.ALLOW
    ? PolicyStatus.ALLOWED
    : PolicyStatus.BLOCKED;
}

function appActionToWebsiteAction(action: PolicyAction) {
  return action === PolicyAction.ALLOW
    ? WebsitePolicyAction.ALLOW
    : WebsitePolicyAction.BLOCK;
}

async function appWithMappingsByBundle(bundleId: string) {
  let app = await prisma.app.findUniqueOrThrow({
    where: { bundleId },
    include: { domainMappings: true },
  });

  if (app.domainMappings.length === 0) {
    await ensureDefaultAppDomainMappings(app.id, app.name);
    app = await prisma.app.findUniqueOrThrow({
      where: { bundleId },
      include: { domainMappings: true },
    });
  }

  return app;
}

async function appWithMappingsById(appId: string) {
  let app = await prisma.app.findUniqueOrThrow({
    where: { id: appId },
    include: { domainMappings: true },
  });

  if (app.domainMappings.length === 0) {
    await ensureDefaultAppDomainMappings(app.id, app.name);
    app = await prisma.app.findUniqueOrThrow({
      where: { id: appId },
      include: { domainMappings: true },
    });
  }

  return app;
}

async function setDeviceAppPolicy(input: {
  action: AppPolicyDnsAction;
  actorId?: string;
  app: AppWithMappings;
  deviceId: string;
}) {
  const status = appActionToPolicyStatus(input.action);
  const domains = input.app.domainMappings.map((mapping) => mapping.domain);

  const [policy, policyChange] = await prisma.$transaction([
    prisma.deviceAppPolicy.upsert({
      where: {
        deviceId_appId: {
          appId: input.app.id,
          deviceId: input.deviceId,
        },
      },
      update: {
        status,
        updatedById: input.actorId ?? null,
      },
      create: {
        appId: input.app.id,
        deviceId: input.deviceId,
        status,
        updatedById: input.actorId ?? null,
      },
    }),
    prisma.policyChange.create({
      data: {
        action: input.action,
        deviceId: input.deviceId,
        metadata: {
          bundleId: input.app.bundleId,
          domains,
          engine: "adguard-home",
          status: dnsPolicyStatus(input.action),
        },
        status: PolicyChangeStatus.SENT,
        targetId: input.app.id,
        targetType: TargetType.APP,
      },
    }),
  ]);

  return { policy, policyChange };
}

async function replaceAppDomainWebsiteRules(input: {
  action: AppPolicyDnsAction;
  actorId?: string;
  app: AppWithMappings;
  deviceId?: string | null;
  scope: AppPolicyDnsScope;
  userId?: string | null;
}) {
  const domains = input.app.domainMappings.map((mapping) => mapping.domain);
  const note = appDomainRuleNote(input.app.id, input.app.name);
  const websiteAction = appActionToWebsiteAction(input.action);
  const target =
    input.scope === WebsitePolicyScope.USER
      ? { deviceId: null, userId: input.userId ?? null }
      : { deviceId: input.deviceId ?? null, userId: null };

  const writes = [
    ...domains.map((domain) =>
      prisma.website.upsert({
        where: { domain },
        update: {},
        create: {
          category: input.app.category,
          defaultPolicy: DefaultPolicy.BLOCKED,
          description: `${input.app.name} DNS policy domain.`,
          domain,
        },
      }),
    ),
    prisma.websitePolicyRule.deleteMany({
      where: {
        OR: [
          { note },
          { note: `App DNS fallback: ${input.app.name} (${input.app.id})` },
        ],
        scope: input.scope,
        source: WebsitePolicySource.SYSTEM,
        ...target,
      },
    }),
  ];

  if (domains.length > 0) {
    writes.push(
      prisma.websitePolicyRule.createMany({
        data: domains.map((domain) => ({
          action: websiteAction,
          createdById: input.actorId ?? null,
          domain,
          note,
          scope: input.scope,
          source: WebsitePolicySource.SYSTEM,
          ...target,
        })),
      }),
    );
  }

  await prisma.$transaction(writes);
}

export async function allowAppByDns(
  deviceId: string,
  bundleId: string,
  actorId?: string,
) {
  const app = await appWithMappingsByBundle(bundleId);
  const result = await setDeviceAppPolicy({
    action: PolicyAction.ALLOW,
    actorId,
    app,
    deviceId,
  });

  await replaceAppDomainWebsiteRules({
    action: PolicyAction.ALLOW,
    actorId,
    app,
    deviceId,
    scope: WebsitePolicyScope.DEVICE,
  });

  if (app.domainMappings.length > 0) {
    await syncAppDomainPolicies(actorId, [deviceId]);
  }

  await logAudit({
    actorId,
    action: "DNS_ALLOW_APP",
    targetType: "APP",
    targetId: app.id,
    metadata: {
      bundleId,
      deviceId,
      domains: app.domainMappings.map((mapping) => mapping.domain),
      status: dnsPolicyStatus(PolicyAction.ALLOW),
    },
  });

  return result;
}

export async function blockAppByDns(
  deviceId: string,
  bundleId: string,
  actorId?: string,
) {
  const app = await appWithMappingsByBundle(bundleId);
  const result = await setDeviceAppPolicy({
    action: PolicyAction.BLOCK,
    actorId,
    app,
    deviceId,
  });

  await replaceAppDomainWebsiteRules({
    action: PolicyAction.BLOCK,
    actorId,
    app,
    deviceId,
    scope: WebsitePolicyScope.DEVICE,
  });

  if (app.domainMappings.length > 0) {
    await syncAppDomainPolicies(actorId, [deviceId]);
  }

  await logAudit({
    actorId,
    action: "DNS_BLOCK_APP",
    targetType: "APP",
    targetId: app.id,
    metadata: {
      bundleId,
      deviceId,
      domains: app.domainMappings.map((mapping) => mapping.domain),
      status: dnsPolicyStatus(PolicyAction.BLOCK),
    },
  });

  return result;
}

export async function setAppPolicyForTarget(input: {
  action: AppPolicyDnsAction;
  actorId?: string;
  appId: string;
  deviceId?: string | null;
  scope: AppPolicyDnsScope;
  userId?: string | null;
}) {
  const app = await appWithMappingsById(input.appId);
  const devices =
    input.scope === WebsitePolicyScope.USER
      ? await prisma.device.findMany({
          where: {
            ownerUserId: input.userId ?? "",
            status: { not: DeviceStatus.ARCHIVED },
          },
          select: { id: true },
        })
      : input.deviceId
        ? [{ id: input.deviceId }]
        : [];

  const results = [];

  for (const device of devices) {
    results.push(
      await setDeviceAppPolicy({
        action: input.action,
        actorId: input.actorId,
        app,
        deviceId: device.id,
      }),
    );
  }

  await replaceAppDomainWebsiteRules({
    action: input.action,
    actorId: input.actorId,
    app,
    deviceId: input.scope === WebsitePolicyScope.DEVICE ? input.deviceId : null,
    scope: input.scope,
    userId: input.scope === WebsitePolicyScope.USER ? input.userId : null,
  });

  if (app.domainMappings.length > 0) {
    await syncAppDomainPolicies(
      input.actorId,
      devices.map((device) => device.id),
    );
  }

  await logAudit({
    actorId: input.actorId,
    action:
      input.action === PolicyAction.ALLOW
        ? "ADMIN_ALLOW_APP_VIA_DNS"
        : "ADMIN_BLOCK_APP_VIA_DNS",
    targetType: "APP",
    targetId: app.id,
    metadata: {
      deviceCount: devices.length,
      deviceId: input.deviceId,
      domains: app.domainMappings.map((mapping) => mapping.domain),
      scope: input.scope,
      status: dnsPolicyStatus(input.action),
      userId: input.userId,
    },
  });

  return results;
}
