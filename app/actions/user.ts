"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  RequestStatus,
  RequestType,
  Role,
  type Prisma,
  WebsitePolicyAction,
} from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { getCurrentUser, requireRole } from "@/lib/auth";
import {
  OPTIONAL_SETUP_CATEGORIES,
  REQUIRED_CATEGORY_KEYS,
} from "@/lib/dns/filter-categories";
import { enqueueUserSetupSyncJob } from "@/lib/jobs/background-jobs";
import { requestDeviceAppByMdm } from "@/lib/mdm/app-policy";
import { prisma } from "@/lib/prisma";
import {
  enableCategoryForDevice,
  saveSetupWebsiteRule,
} from "@/lib/user-setup-service";
import { normalizeDomain, requiredString } from "@/lib/utils";
import { createWebsiteAccessRequest } from "@/lib/website-requests";

async function ensureOwnedDevice(userId: string, deviceId: string) {
  return prisma.device.findFirstOrThrow({
    where: {
      id: deviceId,
      ownerUserId: userId,
      status: { not: "ARCHIVED" },
    },
  });
}

function jsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function domainsFromTextarea(value: FormDataEntryValue | null) {
  return [
    ...new Set(
      String(value ?? "")
        .split(/\r?\n/)
        .map((line) => normalizeDomain(line))
        .filter((domain) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)),
    ),
  ];
}

async function deviceForCode(deviceCode: string) {
  return prisma.device.findUnique({
    where: { deviceCode },
    include: { owner: true },
  });
}

async function assertDeviceCodeAccess(deviceCode: string) {
  const currentUser = await getCurrentUser();
  const device = await deviceForCode(deviceCode);

  if (!device || device.status === "ARCHIVED") {
    redirect("/user?setupError=device-not-found");
  }

  if (
    currentUser?.role === Role.USER &&
    currentUser.id !== device.ownerUserId
  ) {
    redirect("/user?setupError=device-not-found");
  }

  return device;
}

export async function completeUserDeviceSetup(formData: FormData) {
  const deviceCode = requiredString(formData.get("deviceCode"), "Device code");
  const device = await assertDeviceCodeAccess(deviceCode);
  const selectedOptionalCategories = new Set(
    formData
      .getAll("categoryKey")
      .map((value) => String(value))
      .filter((key) =>
        OPTIONAL_SETUP_CATEGORIES.some((category) => category.key === key),
      ),
  );
  const categoryKeys = [
    ...new Set([...REQUIRED_CATEGORY_KEYS, ...selectedOptionalCategories]),
  ];

  for (const categoryKey of categoryKeys) {
    await enableCategoryForDevice({
      categoryKey,
      createdById: device.ownerUserId,
      deviceId: device.id,
    });
  }

  const blockedDomains = domainsFromTextarea(formData.get("blockedWebsites"));
  const allowedDomains = domainsFromTextarea(formData.get("allowedWebsites"));

  for (const domain of blockedDomains) {
    await saveSetupWebsiteRule({
      action: WebsitePolicyAction.BLOCK,
      actorId: device.ownerUserId,
      deviceId: device.id,
      domain,
    });
  }

  for (const domain of allowedDomains) {
    await saveSetupWebsiteRule({
      action: WebsitePolicyAction.ALLOW,
      actorId: device.ownerUserId,
      deviceId: device.id,
      domain,
    });
  }

  const job = await enqueueUserSetupSyncJob({
    categoryKeys,
    deviceId: device.id,
    websiteRuleCount: blockedDomains.length + allowedDomains.length,
  });

  await prisma.device.update({
    where: { id: device.id },
    data: {
      userSetupCompleted: true,
      userSetupCompletedAt: new Date(),
    },
  });

  await logAudit({
    actorId: device.ownerUserId,
    action: "USER_COMPLETE_DEVICE_SETUP",
    targetId: device.id,
    targetType: "DEVICE",
    metadata: jsonInput({
      categoryKeys,
      deviceCode: device.deviceCode,
      jobId: job.id,
      queuedWebsiteRules: blockedDomains.length + allowedDomains.length,
    }),
  });

  revalidatePath("/user");
  revalidatePath(`/admin/devices/${device.id}`);
  redirect(`/user?deviceCode=${encodeURIComponent(device.deviceCode)}&setup=complete`);
}

export async function requestWebsiteByDomain(formData: FormData) {
  const deviceCode = requiredString(formData.get("deviceCode"), "Device code");
  const domain = requiredString(formData.get("domain"), "Domain");
  const reason = requiredString(formData.get("reason"), "Reason");
  const device = await assertDeviceCodeAccess(deviceCode);

  await createWebsiteAccessRequest({
    actorId: device.ownerUserId,
    deviceId: device.id,
    domain,
    reason,
    userId: device.ownerUserId,
  });

  await logAudit({
    actorId: device.ownerUserId,
    action: "USER_REQUEST_WEBSITE_BY_DOMAIN",
    targetType: "DEVICE",
    targetId: device.id,
    metadata: jsonInput({ deviceCode: device.deviceCode, domain }),
  });

  revalidatePath("/user");
  redirect(`/user?deviceCode=${encodeURIComponent(device.deviceCode)}&view=requests`);
}

export async function requestAppByDeviceCode(formData: FormData) {
  const deviceCode = requiredString(formData.get("deviceCode"), "Device code");
  const appId = requiredString(formData.get("appId"), "App");
  const reason = requiredString(formData.get("reason"), "Reason");
  const device = await assertDeviceCodeAccess(deviceCode);

  const existingPending = await prisma.accessRequest.findFirst({
    where: {
      appId,
      deviceId: device.id,
      status: RequestStatus.PENDING,
      type: RequestType.APP_REQUEST,
      userId: device.ownerUserId,
    },
  });

  if (!existingPending) {
    await requestDeviceAppByMdm({
      appId,
      deviceId: device.id,
    });
    await prisma.accessRequest.create({
      data: {
        appId,
        deviceId: device.id,
        reason,
        status: RequestStatus.PENDING,
        type: RequestType.APP_REQUEST,
        userId: device.ownerUserId,
      },
    });
    await logAudit({
      actorId: device.ownerUserId,
      action: "USER_REQUEST_APP_BY_DEVICE_CODE",
      targetId: appId,
      targetType: "APP",
      metadata: jsonInput({ deviceCode: device.deviceCode, deviceId: device.id }),
    });
  }

  revalidatePath("/user");
  redirect(`/user?deviceCode=${encodeURIComponent(device.deviceCode)}&view=requests`);
}

export async function requestAppAccess(formData: FormData) {
  const user = await requireRole(Role.USER);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const appId = requiredString(formData.get("appId"), "App");
  const reason = requiredString(formData.get("reason"), "Reason");

  await ensureOwnedDevice(user.id, deviceId);

  const existingPending = await prisma.accessRequest.findFirst({
    where: {
      type: RequestType.APP_REQUEST,
      userId: user.id,
      deviceId,
      appId,
      status: RequestStatus.PENDING,
    },
  });

  if (!existingPending) {
    await requestDeviceAppByMdm({
      appId,
      deviceId,
    });
    await prisma.accessRequest.create({
      data: {
        type: RequestType.APP_REQUEST,
        userId: user.id,
        deviceId,
        appId,
        reason,
        status: RequestStatus.PENDING,
      },
    });
    await prisma.auditLog.create({
      data: {
        actorId: user.id,
        action: "REQUEST_APP_ACCESS",
        targetType: "APP",
        targetId: appId,
        metadata: { deviceId },
      },
    });
  }

  revalidatePath("/user");
  redirect(`/user?deviceId=${deviceId}&view=requests`);
}

export async function requestWebsiteAccess(formData: FormData) {
  const user = await requireRole(Role.USER);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const websiteId = requiredString(formData.get("websiteId"), "Website");
  const reason = requiredString(formData.get("reason"), "Reason");

  await ensureOwnedDevice(user.id, deviceId);

  const website = await prisma.website.findUniqueOrThrow({
    where: { id: websiteId },
  });

  await createWebsiteAccessRequest({
    actorId: user.id,
    deviceId,
    domain: website.domain,
    reason,
    userId: user.id,
  });

  await logAudit({
    actorId: user.id,
    action: "USER_REQUEST_WORKFLOW_VIEWED",
    targetType: "DEVICE",
    targetId: deviceId,
  });

  revalidatePath("/user");
  redirect(`/user?deviceId=${deviceId}&view=requests`);
}

export async function requestBlockedWebsiteAccess(formData: FormData) {
  const user = await requireRole(Role.USER);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const domain = requiredString(formData.get("domain"), "Domain");

  await ensureOwnedDevice(user.id, deviceId);

  await createWebsiteAccessRequest({
    actorId: user.id,
    deviceId,
    domain,
    reason: "Requested from recently blocked website log.",
    userId: user.id,
  });

  revalidatePath("/user");
  redirect(`/user?deviceId=${deviceId}&view=requests`);
}
