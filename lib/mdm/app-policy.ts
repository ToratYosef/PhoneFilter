import {
  PolicyAction,
  PolicyChangeStatus,
  PolicyStatus,
  TargetType,
} from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { mdmDeviceCapability } from "@/lib/mdm/apple-mdm-provider";
import {
  allowApp as providerAllowApp,
  blockApp as providerBlockApp,
  testConnection,
} from "@/lib/mdm/provider";
import { prisma } from "@/lib/prisma";

function policyActionForStatus(status: PolicyStatus) {
  return status === PolicyStatus.ALLOWED ? PolicyAction.ALLOW : PolicyAction.BLOCK;
}

export async function setDeviceAppPolicyByMdm(input: {
  actorId?: string;
  appId: string;
  deviceId: string;
  status: MdmAppDecisionStatus;
}) {
  const [device, app] = await Promise.all([
    prisma.device.findUniqueOrThrow({ where: { id: input.deviceId } }),
    prisma.app.findUniqueOrThrow({ where: { id: input.appId } }),
  ]);

  const policy = await prisma.deviceAppPolicy.upsert({
    where: {
      deviceId_appId: {
        appId: input.appId,
        deviceId: input.deviceId,
      },
    },
    update: {
      status: input.status,
      updatedById: input.actorId ?? null,
    },
    create: {
      appId: input.appId,
      deviceId: input.deviceId,
      status: input.status,
      updatedById: input.actorId ?? null,
    },
  });
  const capability = mdmDeviceCapability(device);
  const providerConnection = await testConnection();
  const action = policyActionForStatus(input.status);
  const providerResult =
    capability.active && providerConnection.configured
      ? action === PolicyAction.ALLOW
        ? await providerAllowApp(input.deviceId, app.bundleId, input.actorId)
        : await providerBlockApp(input.deviceId, app.bundleId, input.actorId)
      : null;
  const policyChange = providerResult?.policyChangeId
    ? await prisma.policyChange.findUnique({
        where: { id: providerResult.policyChangeId },
      })
    : await prisma.policyChange.create({
        data: {
          action,
          deviceId: input.deviceId,
          metadata: {
            appId: app.id,
            appName: app.name,
            appStoreId: app.appStoreId,
            bundleId: app.bundleId,
            engine: "micromdm",
            enforcementActive: false,
            enforcementMessage:
              "Requires MDM enrollment. DNS app blocking is disabled.",
            providerMessage:
              capability.reason ??
              (providerConnection.configured
                ? providerConnection.message
                : "MicroMDM is not configured."),
            providerConnection,
          },
          status: PolicyChangeStatus.QUEUED,
          targetId: app.id,
          targetType: TargetType.APP,
        },
      });

  await logAudit({
    actorId: input.actorId,
    action: "MDM_SET_DEVICE_APP_POLICY",
    targetType: "APP",
    targetId: app.id,
    metadata: {
      bundleId: app.bundleId,
      deviceId: input.deviceId,
      enforcementActive: capability.active,
      enforcementMessage:
        providerResult?.message ?? capability.reason ?? providerConnection.message,
      policyChangeId: policyChange?.id,
      provider: "micromdm",
      status: input.status,
    },
  });

  return {
    capability,
    command: providerResult?.commandId ?? null,
    delivery: providerResult ?? {
      message:
        "Requires MDM enrollment. DNS app blocking is disabled.",
      ok: false,
      status: "MDM_REQUIRED",
    },
    policy,
    policyChange,
  };
}

export async function requestDeviceAppByMdm(input: {
  appId: string;
  deviceId: string;
}) {
  return prisma.deviceAppPolicy.upsert({
    where: {
      deviceId_appId: {
        appId: input.appId,
        deviceId: input.deviceId,
      },
    },
    update: {
      status: PolicyStatus.REQUESTED,
      updatedById: null,
    },
    create: {
      appId: input.appId,
      deviceId: input.deviceId,
      status: PolicyStatus.REQUESTED,
    },
  });
}
type MdmAppDecisionStatus = "ALLOWED" | "BLOCKED" | "DENIED";
