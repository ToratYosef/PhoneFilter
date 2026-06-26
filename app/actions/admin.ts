"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  BlockyClientIdentifierMode,
  CategoryEnforcementMode,
  DefaultPolicy,
  DeviceSetupStatus,
  DeviceStatus,
  PolicyAction,
  PolicyStatus,
  RequestStatus,
  RequestType,
  Role,
  WebsitePolicyAction,
  WebsitePolicyScope,
  WebsitePolicySource,
  type Prisma,
} from "@/generated/prisma/client";
import {
  importBlockyQueryLogs,
  parseBlockyClientIdentifiers,
  restartBlockyInstances,
  testBlockyResolution,
  validateBlockyConfigs,
  validateBlockyClientIdentifiers,
  validateBlockyDohEndpoints,
} from "@/lib/dns/blocky-provider";
import {
  allowDomainForDevice,
  blockDomainForDevice,
  cleanupPhoneFilterCategoryChunkBlocklists,
  createClient,
  deleteClient,
  generatedAdGuardClientName,
  getClients,
  linkClientToDevice,
  syncAppDomainPolicies,
  testClientQueries,
  updateClient,
} from "@/lib/dns/adguard-provider";
import { dnsClientId, getDnsProvider } from "@/lib/dns/provider";
import {
  ensureDefaultAppMetadataForAllApps,
  localIconPath,
} from "@/lib/apps/domain-mappings";
import {
  categoryRuleNote,
  getFilterCategoryForPolicy,
  REQUIRED_CATEGORY_KEYS,
} from "@/lib/dns/filter-categories";
import { logAudit } from "@/lib/audit";
import { requireRole } from "@/lib/auth";
import { setDeviceAppPolicyByMdm } from "@/lib/mdm/app-policy";
import {
  clearPendingCommands,
  pushRestrictions,
  refreshDeviceInfo,
  syncDevicePolicy,
} from "@/lib/mdm/provider";
import {
  completeEnrollmentSetup,
  decodeLatestDnsProfilePayload,
  pushManagedDnsProfile,
  refreshInstallProfileCommandStatuses,
  type MicroMdmEnrolledDevice,
} from "@/lib/mdm/micromdm-provider";
import {
  enqueueUserSetupSyncJob,
  processPendingBackgroundJobs,
} from "@/lib/jobs/background-jobs";
import { defaultToPolicyStatus } from "@/lib/policy";
import { prisma } from "@/lib/prisma";
import {
  createDeviceProfileRecord,
  createMdmEnrollmentProfileRecord,
} from "@/lib/profile/device-profile-service";
import { enrollmentMobileconfigFilename } from "@/lib/profile/mobileconfig";
import { normalizeDomain, requiredString } from "@/lib/utils";
import { createWebsiteAccessRequest } from "@/lib/website-requests";

function optionalString(value: FormDataEntryValue | null) {
  const text = String(value ?? "").trim();
  return text.length ? text : undefined;
}

function safeRedirectPath(value: FormDataEntryValue | string | null, fallback: string) {
  const text = String(value ?? "").trim();

  if (!text || !text.startsWith("/") || text.startsWith("//")) {
    return fallback;
  }

  return text;
}

function boolFromForm(value: FormDataEntryValue | null) {
  return value === "on" || value === "true";
}

function jsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

async function syncDnsProviderForDevice(deviceId: string, actorId?: string) {
  return getDnsProvider().syncDevice(deviceId, actorId);
}

async function syncAllDnsProviderPolicies(actorId?: string) {
  return getDnsProvider().syncAll(actorId);
}

function defaultPolicyFromForm(value: FormDataEntryValue | null) {
  return String(value) === DefaultPolicy.ALLOWED
    ? DefaultPolicy.ALLOWED
    : DefaultPolicy.BLOCKED;
}

function websitePolicyActionFromForm(value: FormDataEntryValue | null) {
  return String(value) === WebsitePolicyAction.ALLOW
    ? WebsitePolicyAction.ALLOW
    : WebsitePolicyAction.BLOCK;
}

function websitePolicyScopeFromForm(value: FormDataEntryValue | null) {
  if (String(value) === WebsitePolicyScope.USER) {
    return WebsitePolicyScope.USER;
  }

  if (String(value) === WebsitePolicyScope.DEVICE) {
    return WebsitePolicyScope.DEVICE;
  }

  return WebsitePolicyScope.GLOBAL;
}

function appTargetScopeFromForm(value: FormDataEntryValue | null) {
  return String(value) === WebsitePolicyScope.USER
    ? WebsitePolicyScope.USER
    : WebsitePolicyScope.DEVICE;
}

function appDnsPolicyActionFromForm(value: FormDataEntryValue | null) {
  return String(value) === PolicyAction.ALLOW
    ? PolicyAction.ALLOW
    : PolicyAction.BLOCK;
}

function blockyClientIdentifierModeFromForm(value: FormDataEntryValue | null) {
  return String(value) === BlockyClientIdentifierMode.DIRECT
    ? BlockyClientIdentifierMode.DIRECT
    : BlockyClientIdentifierMode.CLIENT_LOOKUP;
}

function localBundleIdForAppName(name: string) {
  return `phonefilter.local.${name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/\.+/g, ".")
    .replace(/^\.|\.$/g, "")}`;
}

function slugPart(value: string) {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "device"
  );
}

type GuidedDeviceType = "iPhone" | "iPad" | "Mac";

const platformByDeviceType: Record<GuidedDeviceType, string> = {
  iPad: "iPadOS",
  iPhone: "iOS",
  Mac: "macOS",
};

function deviceTypeFromForm(value: FormDataEntryValue | null): GuidedDeviceType {
  const deviceType = requiredString(value, "Device type");

  if (deviceType === "iPhone" || deviceType === "iPad" || deviceType === "Mac") {
    return deviceType;
  }

  throw new Error("Choose iPhone, iPad, or Mac.");
}

async function generatedUniqueDeviceCode(input: {
  deviceType: GuidedDeviceType;
  ownerDisplayName: string;
}) {
  const base = `${slugPart(input.ownerDisplayName)}-${slugPart(input.deviceType)}`;

  for (let index = 1; index < 1000; index += 1) {
    const candidate = `${base}-${String(index).padStart(3, "0")}`;
    const existing = await prisma.device.findUnique({
      where: { deviceCode: candidate },
      select: { id: true },
    });

    if (!existing) {
      return candidate;
    }
  }

  return `${base}-${Date.now()}`;
}

function validateAdGuardIdentifier(value: FormDataEntryValue | null) {
  const identifier = requiredString(value, "AdGuard identifier");

  if (/\s/.test(identifier)) {
    throw new Error("AdGuard identifier cannot contain spaces.");
  }

  return identifier;
}

function domainsFromTextarea(value: FormDataEntryValue | null) {
  return [
    ...new Set(
      String(value ?? "")
        .split(/\r?\n/)
        .map((domain) => normalizeDomain(domain))
        .filter((domain) => domain.includes(".")),
    ),
  ];
}

function parseJsonStringArray(value: FormDataEntryValue | null) {
  try {
    const parsed = JSON.parse(String(value ?? "[]"));
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function parseMdmCandidate(value: FormDataEntryValue | null) {
  if (!value) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(String(value)) as MicroMdmEnrolledDevice;
    return parsed?.udid ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function enableRequiredCategoriesForDevice(input: {
  actorId?: string | null;
  deviceId: string;
}) {
  const now = new Date();

  for (const categoryKey of REQUIRED_CATEGORY_KEYS) {
    const { blocklistUrls, category, definition } =
      await getFilterCategoryForPolicy(categoryKey);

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
        createdById: input.actorId ?? null,
        enabled: true,
        enforcementMode: CategoryEnforcementMode.PER_CLIENT_RULES,
        lastSyncedAt: now,
        syncMessage: null,
        syncedToAdGuard: false,
      },
      create: {
        blocklistUrls,
        categoryId: category.id,
        categoryName: definition.name,
        createdById: input.actorId ?? null,
        deviceId: input.deviceId,
        enabled: true,
        enforcementMode: CategoryEnforcementMode.PER_CLIENT_RULES,
        lastSyncedAt: now,
        syncedToAdGuard: false,
      },
    });
  }
}

function redirectToAdGuardLinkPage(
  deviceId: string,
  params: Record<string, string | number>,
) {
  const query = new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)]),
  );

  redirect(`/admin/devices/${deviceId}?tab=settings&${query.toString()}`);
}

function clientNameFromForm(value: FormDataEntryValue | null) {
  return requiredString(value, "AdGuard client name");
}

async function assertDeviceClientLinkIsUnique(input: {
  clientId?: string | null;
  clientName: string;
  deviceId: string;
}) {
  const existing = await prisma.device.findFirst({
    where: {
      id: { not: input.deviceId },
      OR: [
        { adguardClientName: input.clientName },
        ...(input.clientId ? [{ adguardClientId: input.clientId }] : []),
      ],
    },
    select: {
      deviceName: true,
    },
  });

  if (existing) {
    throw new Error(`That AdGuard client is already linked to ${existing.deviceName}.`);
  }
}

function websiteActionToPolicyStatus(action: WebsitePolicyAction) {
  return action === WebsitePolicyAction.ALLOW
    ? PolicyStatus.ALLOWED
    : PolicyStatus.BLOCKED;
}

async function reconcileWebsitePolicyForDeviceDomain(
  deviceId: string,
  domain: string,
  actorId: string,
) {
  const normalizedDomain = normalizeDomain(domain);
  const website = await prisma.website.upsert({
    where: { domain: normalizedDomain },
    update: {},
    create: {
      category: "Website",
      defaultPolicy: DefaultPolicy.BLOCKED,
      description: `${normalizedDomain} website policy.`,
      domain: normalizedDomain,
    },
  });
  const rules = await prisma.websitePolicyRule.findMany({
    where: {
      deviceId,
      domain: normalizedDomain,
      scope: WebsitePolicyScope.DEVICE,
    },
    select: { action: true },
  });
  const effectiveAction = rules.some(
    (rule) => rule.action === WebsitePolicyAction.ALLOW,
  )
    ? WebsitePolicyAction.ALLOW
    : rules.some((rule) => rule.action === WebsitePolicyAction.BLOCK)
      ? WebsitePolicyAction.BLOCK
      : null;
  const status = effectiveAction
    ? websiteActionToPolicyStatus(effectiveAction)
    : defaultToPolicyStatus(website.defaultPolicy);

  await prisma.deviceWebsitePolicy.upsert({
    where: {
      deviceId_websiteId: {
        deviceId,
        websiteId: website.id,
      },
    },
    update: {
      status,
      updatedById: actorId,
    },
    create: {
      deviceId,
      websiteId: website.id,
      status,
      updatedById: actorId,
    },
  });

  return website;
}

export async function approveRequestAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const requestId = requiredString(formData.get("requestId"), "Request");
  const adminNote = optionalString(formData.get("adminNote"));

  const request = await prisma.accessRequest.findUniqueOrThrow({
    where: { id: requestId },
    include: {
      app: true,
      website: true,
    },
  });

  if (request.status !== RequestStatus.PENDING) {
    revalidatePath("/admin/requests");
    return;
  }

  await prisma.accessRequest.update({
    where: { id: requestId },
    data: {
      status: RequestStatus.APPROVED,
      adminNote,
      decidedById: admin.id,
      decidedAt: new Date(),
    },
  });

  if (request.type === RequestType.APP_REQUEST && request.app) {
    await setDeviceAppPolicyByMdm({
      actorId: admin.id,
      appId: request.app.id,
      deviceId: request.deviceId,
      status: PolicyStatus.ALLOWED,
    });
  }

  if (request.type === RequestType.WEBSITE_REQUEST && request.website) {
    await allowDomainForDevice(request.deviceId, request.website.domain, admin.id);
  }

  revalidatePath("/admin/requests");
  revalidatePath("/admin/website-requests");
  revalidatePath(`/admin/devices/${request.deviceId}`);
  revalidatePath("/admin");
  revalidatePath("/user");
}

export async function denyRequestAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const requestId = requiredString(formData.get("requestId"), "Request");
  const adminNote = optionalString(formData.get("adminNote"));

  const request = await prisma.accessRequest.findUniqueOrThrow({
    where: { id: requestId },
    include: {
      app: true,
      website: true,
    },
  });

  if (request.status !== RequestStatus.PENDING) {
    revalidatePath("/admin/requests");
    return;
  }

  await prisma.accessRequest.update({
    where: { id: requestId },
    data: {
      status: RequestStatus.DENIED,
      adminNote,
      decidedById: admin.id,
      decidedAt: new Date(),
    },
  });

  if (request.type === RequestType.APP_REQUEST && request.app) {
    await setDeviceAppPolicyByMdm({
      actorId: admin.id,
      appId: request.app.id,
      deviceId: request.deviceId,
      status: PolicyStatus.DENIED,
    });
  }

  if (request.type === RequestType.WEBSITE_REQUEST && request.website) {
    await blockDomainForDevice(request.deviceId, request.website.domain, admin.id);
    await prisma.deviceWebsitePolicy.update({
      where: {
        deviceId_websiteId: {
          deviceId: request.deviceId,
          websiteId: request.website.id,
        },
      },
      data: { status: PolicyStatus.DENIED },
    });
  }

  revalidatePath("/admin/requests");
  revalidatePath("/admin/website-requests");
  revalidatePath(`/admin/devices/${request.deviceId}`);
  revalidatePath("/admin");
  revalidatePath("/user");
}

export async function createUserAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const role = String(formData.get("role")) === Role.ADMIN ? Role.ADMIN : Role.USER;

  const user = await prisma.user.create({
    data: {
      username: requiredString(formData.get("username"), "Username"),
      displayName: requiredString(formData.get("displayName"), "Display name"),
      email: requiredString(formData.get("email"), "Email").toLowerCase(),
      role,
      isActive: true,
    },
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_CREATE_USER",
    targetType: "USER",
    targetId: user.id,
  });

  revalidatePath("/admin/users");
  redirect(`/admin/users/${user.id}?addDevice=1`);
}

export async function setUserActiveAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const userId = requiredString(formData.get("userId"), "User");
  const isActive = boolFromForm(formData.get("isActive"));

  await prisma.user.update({
    where: { id: userId },
    data: { isActive },
  });

  await logAudit({
    actorId: admin.id,
    action: isActive ? "ADMIN_ENABLE_USER" : "ADMIN_DISABLE_USER",
    targetType: "USER",
    targetId: userId,
  });

  revalidatePath("/admin/users");
}

function actionErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

async function createDeviceWithInitialSetup(input: {
  adminId: string;
  formData: FormData;
}) {
  const ownerUserId = requiredString(input.formData.get("ownerUserId"), "Owner");
  const deviceType = deviceTypeFromForm(input.formData.get("deviceType"));
  const owner = await prisma.user.findUniqueOrThrow({
    where: { id: ownerUserId },
    select: { displayName: true },
  });
  const deviceCode = await generatedUniqueDeviceCode({
    deviceType,
    ownerDisplayName: owner.displayName,
  });

  const device = await prisma.device.create({
    data: {
      ownerUserId,
      deviceName: requiredString(input.formData.get("deviceName"), "Device name"),
      deviceCode,
      enrollmentToken: `enroll-${deviceCode.toLowerCase()}-${Date.now()}`,
      serialNumber: null,
      udid: null,
      platform: platformByDeviceType[deviceType],
      adguardClientName: dnsClientId(deviceCode),
      adguardClientId: dnsClientId(deviceCode),
      blockyClientName: dnsClientId(deviceCode),
      blockyClientIdentifierMode: BlockyClientIdentifierMode.CLIENT_LOOKUP,
      setupStatus: DeviceSetupStatus.NEEDS_ENROLLMENT_PROFILE,
      status: DeviceStatus.ACTIVE,
    },
  });

  const [apps, websites] = await Promise.all([
    prisma.app.findMany(),
    prisma.website.findMany(),
  ]);

  const inheritedPolicyWrites = [
    ...apps.map((app) =>
      prisma.deviceAppPolicy.create({
        data: {
          deviceId: device.id,
          appId: app.id,
          status: defaultToPolicyStatus(app.defaultPolicy),
          updatedById: input.adminId,
        },
      }),
    ),
    ...websites.map((website) =>
      prisma.deviceWebsitePolicy.create({
        data: {
          deviceId: device.id,
          websiteId: website.id,
          status: defaultToPolicyStatus(website.defaultPolicy),
          updatedById: input.adminId,
        },
      }),
    ),
  ];

  if (inheritedPolicyWrites.length > 0) {
    await prisma.$transaction(inheritedPolicyWrites);
  }

  await logAudit({
    actorId: input.adminId,
    action: "ADMIN_CREATE_DEVICE",
    targetType: "DEVICE",
    targetId: device.id,
  });

  let enrollmentProfileReady = true;
  let enrollmentProfileError: string | null = null;

  await createMdmEnrollmentProfileRecord({
    actorId: input.adminId,
    deviceId: device.id,
  }).catch(async (error) => {
    enrollmentProfileReady = false;
    enrollmentProfileError = actionErrorMessage(
      error,
      "Enrollment profile could not be generated.",
    );

    await logAudit({
      actorId: input.adminId,
      action: "ADMIN_CREATE_MDM_ENROLLMENT_PROFILE_FAILED",
      targetType: "DEVICE",
      targetId: device.id,
      metadata: {
        error: enrollmentProfileError,
      },
    });
  });

  await enableRequiredCategoriesForDevice({
    actorId: input.adminId,
    deviceId: device.id,
  })
    .then(() =>
      enqueueUserSetupSyncJob({
        categoryKeys: REQUIRED_CATEGORY_KEYS,
        deviceId: device.id,
        websiteRuleCount: 0,
      }),
    )
    .then((job) =>
      logAudit({
        actorId: input.adminId,
        action: "ADMIN_ENABLE_REQUIRED_DEVICE_CATEGORIES",
        targetType: "DEVICE",
        targetId: device.id,
        metadata: {
          categoryKeys: REQUIRED_CATEGORY_KEYS,
          jobId: job.id,
        },
      }),
    )
    .catch((error) =>
      logAudit({
        actorId: input.adminId,
        action: "ADMIN_ENABLE_REQUIRED_DEVICE_CATEGORIES_FAILED",
        targetType: "DEVICE",
        targetId: device.id,
        metadata: {
          categoryKeys: REQUIRED_CATEGORY_KEYS,
          error: error instanceof Error ? error.message : String(error),
        },
      }),
    );

  await getDnsProvider()
    .ensureClient(device.id)
    .then((result) =>
      logAudit({
        actorId: input.adminId,
        action: (result as { configured?: boolean }).configured === false
          ? "DNS_CLIENT_PENDING"
          : "DNS_CLIENT_READY",
        targetType: "DEVICE",
        targetId: device.id,
        metadata: jsonInput({ result }),
      }),
    )
    .catch((error) =>
      logAudit({
        actorId: input.adminId,
        action: "DNS_CLIENT_SETUP_FAILED",
        targetType: "DEVICE",
        targetId: device.id,
        metadata: {
          error: error instanceof Error ? error.message : String(error),
        },
      }),
    );

  revalidatePath("/admin/devices");
  revalidatePath("/admin/users");
  revalidatePath("/admin");

  return {
    device,
    enrollmentProfileError,
    enrollmentProfileReady,
    ownerName: owner.displayName,
  };
}

export async function createDeviceAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const { device } = await createDeviceWithInitialSetup({
    adminId: admin.id,
    formData,
  });

  redirect(`/admin/devices/${device.id}?tab=profile&enrollment=created`);
}

export async function createDeviceEnrollmentFlowAction(formData: FormData) {
  try {
    const admin = await requireRole(Role.ADMIN);
    const { device, enrollmentProfileError, enrollmentProfileReady, ownerName } =
      await createDeviceWithInitialSetup({
        adminId: admin.id,
        formData,
      });

    return {
      device: {
        deviceCode: device.deviceCode,
        deviceName: device.deviceName,
        id: device.id,
        ownerName,
        platform: device.platform,
      },
      downloadFilename: enrollmentMobileconfigFilename(device.deviceCode),
      downloadUrl: `/api/devices/${device.id}/enrollment-profile/download`,
      error: enrollmentProfileError,
      ok: true,
      profileReady: enrollmentProfileReady,
    };
  } catch (error) {
    return {
      error: actionErrorMessage(error, "Device could not be created."),
      ok: false,
      profileReady: false,
    };
  }
}

export async function checkDeviceEnrollmentFlowAction(formData: FormData) {
  try {
    const admin = await requireRole(Role.ADMIN);
    const deviceId = requiredString(formData.get("deviceId"), "Device");
    const result = await completeEnrollmentSetup({
      actorId: admin.id,
      deviceId,
    });
    const device = await prisma.device.findUnique({
      where: { id: deviceId },
      select: {
        deviceCode: true,
        deviceName: true,
        id: true,
        mdmEnrolled: true,
        mdmUdid: true,
        serialNumber: true,
        setupStatus: true,
      },
    });

    revalidatePath(`/admin/devices/${deviceId}`);
    revalidatePath("/admin/devices");

    return {
      candidatesCount: result.candidates?.length ?? 0,
      complete: result.complete,
      device,
      error: result.matched && !result.complete ? result.message : null,
      matched: result.matched,
      message: result.message,
      ok: true,
      status: result.matched
        ? result.complete
          ? "success"
          : "failed"
        : "failed",
    };
  } catch (error) {
    return {
      complete: false,
      error: actionErrorMessage(error, "Enrollment check failed."),
      matched: false,
      message: actionErrorMessage(error, "Enrollment check failed."),
      ok: false,
      status: "failed",
    };
  }
}

export async function setDeviceStatusAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const status = requiredString(formData.get("status"), "Status") as DeviceStatus;

  await prisma.device.update({
    where: { id: deviceId },
    data: { status },
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_SET_DEVICE_STATUS",
    targetType: "DEVICE",
    targetId: deviceId,
    metadata: { status },
  });

  revalidatePath("/admin/devices");
  revalidatePath(`/admin/devices/${deviceId}`);
}

export async function updateDeviceSettingsAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const existing = await prisma.device.findUniqueOrThrow({
    where: { id: deviceId },
  });
  const ownerUserId = optionalString(formData.get("ownerUserId"));
  const statusValue = (optionalString(formData.get("status")) ??
    existing.status) as DeviceStatus;
  const status = Object.values(DeviceStatus).includes(statusValue)
    ? statusValue
    : DeviceStatus.ACTIVE;
  const nextDeviceCode =
    optionalString(formData.get("deviceCode")) ?? existing.deviceCode;
  const nextBlockyClientName =
    !existing.blockyClientName || existing.blockyClientName === existing.deviceCode
      ? dnsClientId(nextDeviceCode)
      : existing.blockyClientName;

  const device = await prisma.device.update({
    where: { id: deviceId },
    data: {
      ...(ownerUserId ? { ownerUserId } : {}),
      blockyClientName: nextBlockyClientName,
      deviceCode: nextDeviceCode,
      deviceName: requiredString(formData.get("deviceName"), "Device name"),
      platform: optionalString(formData.get("platform")) ?? existing.platform,
      serialNumber:
        formData.has("serialNumber")
          ? (optionalString(formData.get("serialNumber")) ?? null)
          : existing.serialNumber,
      status,
      udid:
        formData.has("udid")
          ? (optionalString(formData.get("udid")) ?? null)
          : existing.udid,
    },
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_UPDATE_DEVICE_SETTINGS",
    targetType: "DEVICE",
    targetId: device.id,
    metadata: {
      adguardClientName: device.adguardClientName,
      deviceCode: device.deviceCode,
      status: device.status,
    },
  });

  await syncDnsProviderForDevice(deviceId, admin.id).catch(() => undefined);

  revalidatePath("/admin/devices");
  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/user");
}

export async function updateBlockyClientIdentifiersAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const mode = blockyClientIdentifierModeFromForm(formData.get("mode"));
  const identifiers = validateBlockyClientIdentifiers({
    identifiers: parseBlockyClientIdentifiers(formData.get("identifiers")),
    mode,
  });
  const existing = await prisma.device.findUniqueOrThrow({
    where: { id: deviceId },
    select: { deviceCode: true },
  });
  const clientName =
    optionalString(formData.get("clientName")) ?? dnsClientId(existing.deviceCode);

  await prisma.device.update({
    where: { id: deviceId },
    data: {
      blockyClientIdentifierMode: mode,
      blockyClientIdentifiers: jsonInput(identifiers),
      blockyClientName: clientName,
    },
  });

  const syncResult = await syncDnsProviderForDevice(deviceId, admin.id);

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_UPDATE_BLOCKY_CLIENT_IDENTIFIERS",
    targetType: "DEVICE",
    targetId: deviceId,
    metadata: jsonInput({
      clientName,
      identifiers,
      mode,
      syncResult,
    }),
  });

  revalidatePath("/admin/devices");
  revalidatePath(`/admin/devices/${deviceId}`);
  redirect(`/admin/devices/${deviceId}?tab=settings&blocky=updated`);
}

export async function testBlockyResolutionAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const domain = requiredString(formData.get("domain"), "Domain");
  const result = await testBlockyResolution({
    deviceId,
    domain,
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_TEST_BLOCKY_RESOLUTION",
    targetType: "DEVICE",
    targetId: deviceId,
    metadata: jsonInput(result),
  });

  revalidatePath(`/admin/devices/${deviceId}`);
  redirect(`/admin/devices/${deviceId}?tab=settings&blockyTest=1`);
}

export async function rebuildSyncBlockyConfigAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = optionalString(formData.get("deviceId"));
  const redirectTo = safeRedirectPath(formData.get("redirectTo"), "/admin/dns");
  const query = new URLSearchParams({
    blockySync: "success",
  });

  try {
    const result = deviceId
      ? await syncDnsProviderForDevice(deviceId, admin.id)
      : await syncAllDnsProviderPolicies(admin.id);
    const status = typeof result === "object" && result && "status" in result
      ? String((result as { status?: unknown }).status)
      : "SENT";
    const error = typeof result === "object" && result && "error" in result
      ? String((result as { error?: unknown }).error ?? "")
      : "";

    if (status === "FAILED" || error) {
      query.set("blockySync", "error");
      query.set("message", error || "Blocky config rebuild failed.");
    } else {
      query.set("message", "Blocky config rebuilt and health checks recorded.");
    }
  } catch (error) {
    query.set("blockySync", "error");
    query.set(
      "message",
      error instanceof Error ? error.message : "Blocky config rebuild failed.",
    );
  }

  revalidatePath("/admin/dns");

  if (deviceId) {
    revalidatePath(`/admin/devices/${deviceId}`);
  } else {
    revalidatePath("/admin/devices");
  }

  redirect(`${redirectTo}${redirectTo.includes("?") ? "&" : "?"}${query.toString()}`);
}

export async function validateBlockyConfigsAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = optionalString(formData.get("deviceId"));
  const redirectTo = safeRedirectPath(formData.get("redirectTo"), "/admin/dns");
  const query = new URLSearchParams({ blockyValidate: "success" });

  try {
    const results = await validateBlockyConfigs({ actorId: admin.id, deviceId });
    const failed = results.filter((result) => !result.health.configValid).length;

    query.set(
      "message",
      failed === 0
        ? `Validated ${results.length} Blocky config${results.length === 1 ? "" : "s"}.`
        : `${failed} Blocky config${failed === 1 ? "" : "s"} failed validation.`,
    );

    if (failed > 0) {
      query.set("blockyValidate", "error");
    }
  } catch (error) {
    query.set("blockyValidate", "error");
    query.set(
      "message",
      error instanceof Error ? error.message : "Blocky validation failed.",
    );
  }

  revalidatePath("/admin/dns");

  if (deviceId) {
    revalidatePath(`/admin/devices/${deviceId}`);
  }

  redirect(`${redirectTo}${redirectTo.includes("?") ? "&" : "?"}${query.toString()}`);
}

export async function restartBlockyInstancesAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = optionalString(formData.get("deviceId"));
  const redirectTo = safeRedirectPath(formData.get("redirectTo"), "/admin/dns");
  const query = new URLSearchParams({ blockyRestart: "success" });

  try {
    const result = await restartBlockyInstances({ actorId: admin.id, deviceId });
    const failed = result.commandResults.filter((item) => !item.ok).length;

    query.set(
      "message",
      failed === 0
        ? `Restarted ${result.deviceCount} Blocky instance${result.deviceCount === 1 ? "" : "s"}.`
        : `${failed} Blocky restart command${failed === 1 ? "" : "s"} failed.`,
    );

    if (failed > 0) {
      query.set("blockyRestart", "error");
    }
  } catch (error) {
    query.set("blockyRestart", "error");
    query.set(
      "message",
      error instanceof Error ? error.message : "Blocky restart failed.",
    );
  }

  revalidatePath("/admin/dns");

  if (deviceId) {
    revalidatePath(`/admin/devices/${deviceId}`);
  }

  redirect(`${redirectTo}${redirectTo.includes("?") ? "&" : "?"}${query.toString()}`);
}

export async function validateBlockyDohEndpointsAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = optionalString(formData.get("deviceId"));
  const redirectTo = safeRedirectPath(formData.get("redirectTo"), "/admin/dns");
  const query = new URLSearchParams({ blockyDoh: "success" });

  try {
    const results = await validateBlockyDohEndpoints({ actorId: admin.id, deviceId });
    const failed = results.filter((result) => !result.health.dohHealthy).length;

    query.set(
      "message",
      failed === 0
        ? `Validated ${results.length} DoH endpoint${results.length === 1 ? "" : "s"}.`
        : `${failed} DoH endpoint${failed === 1 ? "" : "s"} failed.`,
    );

    if (failed > 0) {
      query.set("blockyDoh", "error");
    }
  } catch (error) {
    query.set("blockyDoh", "error");
    query.set(
      "message",
      error instanceof Error ? error.message : "Blocky DoH validation failed.",
    );
  }

  revalidatePath("/admin/dns");

  if (deviceId) {
    revalidatePath(`/admin/devices/${deviceId}`);
  }

  redirect(`${redirectTo}${redirectTo.includes("?") ? "&" : "?"}${query.toString()}`);
}

export async function importBlockyLogsAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = optionalString(formData.get("deviceId"));
  const result = await importBlockyQueryLogs({
    actorId: admin.id,
    deviceId,
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_IMPORT_BLOCKY_LOGS",
    targetId: deviceId,
    targetType: "DNS",
    metadata: jsonInput(result),
  });

  revalidatePath("/admin/dns");
  revalidatePath("/admin/devices");
  if (deviceId) {
    revalidatePath(`/admin/devices/${deviceId}`);
    redirect(`/admin/devices/${deviceId}?tab=logs&blockyLogs=imported`);
  }
}

export async function generateAdGuardClientNameAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: deviceId },
    select: { deviceCode: true },
  });
  const clientName = generatedAdGuardClientName(device.deviceCode);

  await assertDeviceClientLinkIsUnique({
    clientName,
    deviceId,
  });

  await prisma.device.update({
    where: { id: deviceId },
    data: { adguardClientName: clientName },
  });

  await logAudit({
    actorId: admin.id,
    action: "ADGUARD_GENERATE_CLIENT_NAME",
    targetId: deviceId,
    targetType: "DEVICE",
    metadata: { clientName },
  });

  revalidatePath("/admin/devices");
  revalidatePath(`/admin/devices/${deviceId}`);
}

export async function createOrUpdateAdGuardClientForDeviceAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  let redirectParams: Record<string, string | number>;

  try {
    const device = await prisma.device.findUniqueOrThrow({
      where: { id: deviceId },
    });
    const clientName = generatedAdGuardClientName(device.deviceCode);
    const identifier = validateAdGuardIdentifier(device.deviceCode);

    await assertDeviceClientLinkIsUnique({
      clientId: identifier,
      clientName,
      deviceId,
    });

    const { clients } = await getClients();
    const existingClient = clients.find((client) => client.name === clientName);
    const existingClientMatchesThisDevice =
      device.adguardClientName === clientName ||
      (existingClient?.ids ?? []).includes(identifier);

    if (existingClient && !existingClientMatchesThisDevice) {
      throw new Error(
        `AdGuard client "${clientName}" already exists with a different identifier. Use the advanced debug override only if it belongs to this device.`,
      );
    }

    const client = existingClient
      ? await updateClient(clientName, [identifier])
      : await createClient(clientName, [identifier]);

    await linkClientToDevice(deviceId, client.name, identifier);
    await logAudit({
      actorId: admin.id,
      action: existingClient
        ? "ADGUARD_UPDATE_CLIENT_FOR_DEVICE"
        : "ADGUARD_CREATE_CLIENT_FOR_DEVICE",
      targetId: deviceId,
      targetType: "DEVICE",
      metadata: {
        clientName: client.name,
        identifiers: client.ids ?? [identifier],
      },
    });

    revalidatePath("/admin/devices");
    revalidatePath(`/admin/devices/${deviceId}`);
    revalidatePath(`/admin/devices/${deviceId}/adguard`);
    redirectParams = {
      status: "linked",
      message: "AdGuard client created or updated and linked.",
    };
  } catch (error) {
    redirectParams = {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  redirectToAdGuardLinkPage(deviceId, redirectParams);
}

export async function saveAdGuardClientLinkAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  let redirectParams: Record<string, string | number>;

  try {
    const clientName = clientNameFromForm(formData.get("clientName"));
    const clientId = optionalString(formData.get("clientId"));

    await assertDeviceClientLinkIsUnique({
      clientId,
      clientName,
      deviceId,
    });
    await linkClientToDevice(deviceId, clientName, clientId);
    await logAudit({
      actorId: admin.id,
      action: "ADGUARD_LINK_CLIENT_TO_DEVICE",
      targetId: deviceId,
      targetType: "DEVICE",
      metadata: { clientId, clientName },
    });

    revalidatePath("/admin/devices");
    revalidatePath(`/admin/devices/${deviceId}`);
    revalidatePath(`/admin/devices/${deviceId}/adguard`);
    redirectParams = {
      status: "linked",
      message: "AdGuard client linked to device.",
    };
  } catch (error) {
    redirectParams = {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  redirectToAdGuardLinkPage(deviceId, redirectParams);
}

export async function removeAdGuardClientIdentifierAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  let redirectParams: Record<string, string | number>;

  try {
    const clientName = clientNameFromForm(formData.get("clientName"));
    const identifier = requiredString(formData.get("identifier"), "Identifier");
    const device = await prisma.device.findUniqueOrThrow({
      where: { id: deviceId },
      select: {
        adguardClientId: true,
        adguardClientName: true,
      },
    });
    const { clients } = await getClients();
    const existingClient = clients.find((client) => client.name === clientName);

    if (!existingClient) {
      throw new Error(`AdGuard client "${clientName}" does not exist.`);
    }

    const nextIdentifiers = (existingClient.ids ?? []).filter(
      (existingIdentifier) => existingIdentifier !== identifier,
    );

    if (nextIdentifiers.length === (existingClient.ids ?? []).length) {
      throw new Error(`Identifier "${identifier}" is not on ${clientName}.`);
    }

    if (nextIdentifiers.length === 0) {
      throw new Error("Cannot remove the last identifier from an AdGuard client.");
    }

    await updateClient(clientName, nextIdentifiers);

    if (device.adguardClientName === clientName) {
      await linkClientToDevice(
        deviceId,
        clientName,
        device.adguardClientId === identifier
          ? nextIdentifiers[0]
          : (device.adguardClientId ?? nextIdentifiers[0]),
      );
    }

    await logAudit({
      actorId: admin.id,
      action: "ADGUARD_REMOVE_CLIENT_IDENTIFIER",
      targetId: deviceId,
      targetType: "DEVICE",
      metadata: {
        clientName,
        identifier,
        remainingIdentifiers: nextIdentifiers,
      },
    });

    revalidatePath("/admin/devices");
    revalidatePath(`/admin/devices/${deviceId}`);
    revalidatePath(`/admin/devices/${deviceId}/adguard`);
    redirectParams = {
      status: "linked",
      message: `Removed identifier ${identifier} from ${clientName}.`,
    };
  } catch (error) {
    redirectParams = {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  redirectToAdGuardLinkPage(deviceId, redirectParams);
}

export async function deleteAdGuardClientAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  let redirectParams: Record<string, string | number>;

  try {
    const clientName = clientNameFromForm(formData.get("clientName"));
    const deletedClient = await deleteClient(clientName);
    const identifiers = deletedClient.ids ?? [];
    const linkedDeviceFilter = {
      OR: [
        { adguardClientName: clientName },
        ...(identifiers.length
          ? [{ adguardClientId: { in: identifiers } }]
          : []),
      ],
    };
    const unlinkedDevices = await prisma.device.updateMany({
      where: linkedDeviceFilter,
      data: {
        adguardClientId: null,
        adguardClientName: null,
      },
    });

    await logAudit({
      actorId: admin.id,
      action: "ADGUARD_DELETE_CLIENT",
      targetId: deviceId,
      targetType: "DEVICE",
      metadata: {
        clientName,
        identifiers,
        unlinkedDeviceCount: unlinkedDevices.count,
      },
    });

    revalidatePath("/admin/devices");
    revalidatePath(`/admin/devices/${deviceId}`);
    revalidatePath(`/admin/devices/${deviceId}/adguard`);
    redirectParams = {
      status: "linked",
      message: `Deleted AdGuard client ${clientName} and unlinked ${unlinkedDevices.count} PhoneFilter device${unlinkedDevices.count === 1 ? "" : "s"}.`,
    };
  } catch (error) {
    redirectParams = {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  redirectToAdGuardLinkPage(deviceId, redirectParams);
}

export async function testAdGuardClientMatchAction(formData: FormData) {
  await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  let redirectParams: Record<string, string | number>;

  try {
    const clientName = clientNameFromForm(formData.get("clientName"));
    const queries = await testClientQueries(clientName);

    redirectParams = {
      client: clientName,
      matches: queries.length,
      status: "tested",
      message:
        queries.length > 0
          ? `Found ${queries.length} recent DNS queries for this client.`
          : "No recent DNS queries found for this client yet.",
    };
  } catch (error) {
    redirectParams = {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  redirectToAdGuardLinkPage(deviceId, redirectParams);
}

export async function createAppAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const defaultPolicy = defaultPolicyFromForm(formData.get("defaultPolicy"));
  const name = requiredString(formData.get("name"), "Name");

  const app = await prisma.app.create({
    data: {
      name,
      bundleId: requiredString(formData.get("bundleId"), "Bundle ID"),
      appStoreId: optionalString(formData.get("appStoreId")),
      category: requiredString(formData.get("category"), "Category"),
      iconUrl: localIconPath(optionalString(formData.get("iconUrl")), name),
      description: optionalString(formData.get("description")),
      defaultPolicy,
    },
  });

  const devices = await prisma.device.findMany({
    select: { id: true },
  });

  if (devices.length > 0) {
    await prisma.$transaction(
      devices.map((device) =>
        prisma.deviceAppPolicy.create({
          data: {
            deviceId: device.id,
            appId: app.id,
            status: defaultToPolicyStatus(defaultPolicy),
            updatedById: admin.id,
          },
        }),
      ),
    );
  }

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_CREATE_APP",
    targetType: "APP",
    targetId: app.id,
    metadata: {
      appStoreId: app.appStoreId,
      bundleId: app.bundleId,
      enforcement: "apple-mdm",
    },
  });

  revalidatePath("/admin/apps");
  revalidatePath("/user");
}

export async function createDeviceAppCatalogItemAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const defaultPolicy = defaultPolicyFromForm(formData.get("defaultPolicy"));
  const name = requiredString(formData.get("name"), "Name");
  const bundleId =
    optionalString(formData.get("bundleId")) ?? localBundleIdForAppName(name);
  const category = requiredString(formData.get("category"), "Category");

  const app = await prisma.app.upsert({
    where: { bundleId },
    update: {
      appStoreId: optionalString(formData.get("appStoreId")),
      category,
      defaultPolicy,
      description: optionalString(formData.get("description")),
      iconUrl: localIconPath(optionalString(formData.get("iconUrl")), name),
      name,
    },
    create: {
      bundleId,
      appStoreId: optionalString(formData.get("appStoreId")),
      category,
      defaultPolicy,
      description: optionalString(formData.get("description")),
      iconUrl: localIconPath(optionalString(formData.get("iconUrl")), name),
      name,
    },
  });

  await prisma.deviceAppPolicy.upsert({
    where: {
      deviceId_appId: {
        appId: app.id,
        deviceId,
      },
    },
    update: {
      status: defaultToPolicyStatus(defaultPolicy),
      updatedById: admin.id,
    },
    create: {
      appId: app.id,
      deviceId,
      status: defaultToPolicyStatus(defaultPolicy),
      updatedById: admin.id,
    },
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_CREATE_DEVICE_APP_CATALOG_ITEM",
    targetType: "APP",
    targetId: app.id,
    metadata: { bundleId, defaultPolicy, deviceId, enforcement: "apple-mdm" },
  });

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/apps");
  revalidatePath("/user");
}

async function ensureAppLibraryItem(appName: string) {
  const name = requiredString(appName, "App name");
  const bundleId = localBundleIdForAppName(name);
  const existing = await prisma.app.findFirst({
    where: {
      OR: [{ bundleId }, { name }],
    },
  });
  const app = existing
    ? await prisma.app.update({
        where: { id: existing.id },
        data: {
          iconUrl: localIconPath(existing.iconUrl, name),
          name,
        },
      })
    : await prisma.app.create({
        data: {
          bundleId,
          category: "App",
          defaultPolicy: DefaultPolicy.BLOCKED,
          description: `${name} DNS policy app.`,
          iconUrl: localIconPath(null, name),
          name,
        },
      });

  return prisma.app.findUniqueOrThrow({
    where: { id: app.id },
    include: { domainMappings: true },
  });
}

export async function saveDeviceAppAssignmentsAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const allowApps = parseJsonStringArray(formData.get("allowApps"));
  const denyApps = parseJsonStringArray(formData.get("denyApps"));
  const changedApps = new Set([...allowApps, ...denyApps]);

  for (const appName of changedApps) {
    const app = await ensureAppLibraryItem(appName);

    if (allowApps.includes(appName)) {
      await setDeviceAppPolicyByMdm({
        actorId: admin.id,
        appId: app.id,
        deviceId,
        status: PolicyStatus.ALLOWED,
      });
    }

    if (denyApps.includes(appName)) {
      await setDeviceAppPolicyByMdm({
        actorId: admin.id,
        appId: app.id,
        deviceId,
        status: PolicyStatus.BLOCKED,
      });
    }
  }

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_SAVE_DEVICE_APP_ASSIGNMENTS",
    targetType: "DEVICE",
    targetId: deviceId,
    metadata: {
      allowApps,
      denyApps,
      enforcement: "apple-mdm",
      pendingChangeCount: changedApps.size,
    },
  });

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/apps");
  revalidatePath("/user");
}

export async function updateAppDefaultPolicyAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const appId = requiredString(formData.get("appId"), "App");
  const defaultPolicy = defaultPolicyFromForm(formData.get("defaultPolicy"));

  await prisma.app.update({
    where: { id: appId },
    data: { defaultPolicy },
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_UPDATE_APP_DEFAULT_POLICY",
    targetType: "APP",
    targetId: appId,
    metadata: { defaultPolicy },
  });

  revalidatePath("/admin/apps");
}

export async function deleteAppAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const appId = requiredString(formData.get("appId"), "App");

  await prisma.websitePolicyRule.deleteMany({
    where: {
      note: { contains: `(${appId})` },
      source: WebsitePolicySource.SYSTEM,
    },
  });

  await prisma.app.delete({
    where: { id: appId },
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_DELETE_APP",
    targetType: "APP",
    targetId: appId,
  });

  await syncAppDomainPolicies(admin.id);

  revalidatePath("/admin/apps");
  revalidatePath("/user");
}

export async function createWebsiteAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const defaultPolicy = defaultPolicyFromForm(formData.get("defaultPolicy"));

  const website = await prisma.website.create({
    data: {
      domain: normalizeDomain(requiredString(formData.get("domain"), "Domain")),
      category: requiredString(formData.get("category"), "Category"),
      description: optionalString(formData.get("description")),
      defaultPolicy,
    },
  });

  const devices = await prisma.device.findMany({
    select: { id: true },
  });

  if (devices.length > 0) {
    await prisma.$transaction(
      devices.map((device) =>
        prisma.deviceWebsitePolicy.create({
          data: {
            deviceId: device.id,
            websiteId: website.id,
            status: defaultToPolicyStatus(defaultPolicy),
            updatedById: admin.id,
          },
        }),
      ),
    );
  }

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_CREATE_WEBSITE",
    targetType: "WEBSITE",
    targetId: website.id,
  });

  revalidatePath("/admin/websites");
  revalidatePath("/user");
}

export async function updateWebsiteDefaultPolicyAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const websiteId = requiredString(formData.get("websiteId"), "Website");
  const defaultPolicy = defaultPolicyFromForm(formData.get("defaultPolicy"));

  await prisma.website.update({
    where: { id: websiteId },
    data: { defaultPolicy },
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_UPDATE_WEBSITE_DEFAULT_POLICY",
    targetType: "WEBSITE",
    targetId: websiteId,
    metadata: { defaultPolicy },
  });

  revalidatePath("/admin/websites");
}

export async function deleteWebsiteAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const websiteId = requiredString(formData.get("websiteId"), "Website");

  await prisma.website.delete({
    where: { id: websiteId },
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_DELETE_WEBSITE",
    targetType: "WEBSITE",
    targetId: websiteId,
  });

  revalidatePath("/admin/websites");
  revalidatePath("/user");
}

export async function createWebsitePolicyRuleAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const domain = normalizeDomain(requiredString(formData.get("domain"), "Domain"));
  const scope = WebsitePolicyScope.DEVICE;
  const action = websitePolicyActionFromForm(formData.get("action"));
  const userId = null;
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const note = optionalString(formData.get("note"));

  const existing = await prisma.websitePolicyRule.findFirst({
    where: {
      action,
      deviceId,
      domain,
      scope,
      source: WebsitePolicySource.ADMIN,
      userId,
    },
  });

  const rule = existing
    ? await prisma.websitePolicyRule.update({
        where: { id: existing.id },
        data: {
          createdById: admin.id,
          note,
        },
      })
    : await prisma.websitePolicyRule.create({
        data: {
          action,
          createdById: admin.id,
          deviceId,
          domain,
          note,
          scope,
          source: WebsitePolicySource.ADMIN,
          userId,
        },
      });

  await reconcileWebsitePolicyForDeviceDomain(deviceId, domain, admin.id);
  await syncAllDnsProviderPolicies(admin.id);

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_CREATE_WEBSITE_POLICY_RULE",
    targetType: "WEBSITE_POLICY_RULE",
    targetId: rule.id,
    metadata: { action, domain, scope, userId, deviceId, note },
  });

  revalidatePath("/admin/websites");
  revalidatePath("/admin/dns");
  revalidatePath("/admin/dns/blocklist");
  if (deviceId) {
    revalidatePath(`/admin/devices/${deviceId}`);
  }
  revalidatePath("/user");
}

export async function createDeviceWebsitePolicyRuleAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const domain = normalizeDomain(requiredString(formData.get("domain"), "Domain"));
  const action = websitePolicyActionFromForm(formData.get("action"));
  const note = optionalString(formData.get("note"));
  const oppositeAction =
    action === WebsitePolicyAction.ALLOW
      ? WebsitePolicyAction.BLOCK
      : WebsitePolicyAction.ALLOW;

  const existing = await prisma.websitePolicyRule.findFirst({
    where: {
      action,
      deviceId,
      domain,
      scope: WebsitePolicyScope.DEVICE,
      source: WebsitePolicySource.ADMIN,
    },
  });

  const rule = await prisma.$transaction(async (tx) => {
    await tx.websitePolicyRule.deleteMany({
      where: {
        action: oppositeAction,
        deviceId,
        domain,
        scope: WebsitePolicyScope.DEVICE,
        source: WebsitePolicySource.ADMIN,
      },
    });

    return existing
      ? tx.websitePolicyRule.update({
          where: { id: existing.id },
          data: {
            createdById: admin.id,
            note,
          },
        })
      : tx.websitePolicyRule.create({
          data: {
            action,
            createdById: admin.id,
            deviceId,
            domain,
            note,
            scope: WebsitePolicyScope.DEVICE,
            source: WebsitePolicySource.ADMIN,
          },
        });
  });

  await reconcileWebsitePolicyForDeviceDomain(deviceId, domain, admin.id);
  await syncAllDnsProviderPolicies(admin.id);

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_CREATE_DEVICE_WEBSITE_POLICY_RULE",
    targetType: "WEBSITE_POLICY_RULE",
    targetId: rule.id,
    metadata: { action, deviceId, domain, note },
  });

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/websites");
  revalidatePath("/admin/dns");
  revalidatePath("/user");
}

export async function addDeviceWebsiteDomainsAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const action = websitePolicyActionFromForm(formData.get("action"));
  const note = optionalString(formData.get("note"));
  const domains = domainsFromTextarea(formData.get("domains"));

  for (const domain of domains) {
    const oppositeAction =
      action === WebsitePolicyAction.ALLOW
        ? WebsitePolicyAction.BLOCK
        : WebsitePolicyAction.ALLOW;

    await prisma.$transaction(async (tx) => {
      await tx.websitePolicyRule.deleteMany({
        where: {
          action: oppositeAction,
          deviceId,
          domain,
          scope: WebsitePolicyScope.DEVICE,
          source: WebsitePolicySource.ADMIN,
        },
      });

      const existing = await tx.websitePolicyRule.findFirst({
        where: {
          action,
          deviceId,
          domain,
          scope: WebsitePolicyScope.DEVICE,
          source: WebsitePolicySource.ADMIN,
        },
      });

      if (existing) {
        await tx.websitePolicyRule.update({
          where: { id: existing.id },
          data: { createdById: admin.id, note },
        });
      } else {
        await tx.websitePolicyRule.create({
          data: {
            action,
            createdById: admin.id,
            deviceId,
            domain,
            note,
            scope: WebsitePolicyScope.DEVICE,
            source: WebsitePolicySource.ADMIN,
          },
        });
      }
    });

    await reconcileWebsitePolicyForDeviceDomain(deviceId, domain, admin.id);
  }

  await syncAllDnsProviderPolicies(admin.id);

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_ADD_DEVICE_WEBSITE_DOMAINS",
    targetType: "DEVICE",
    targetId: deviceId,
    metadata: { action, domains, note },
  });

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/websites");
  revalidatePath("/admin/dns");
  revalidatePath("/user");
}

export async function syncDeviceWebsiteRulesAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");

  await syncDnsProviderForDevice(deviceId, admin.id);

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/dns");
}

export async function syncMdmStatusAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");

  await refreshDeviceInfo(deviceId, admin.id);

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/devices");
}

export async function pushMdmAppPolicyAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");

  await syncDevicePolicy(deviceId, admin.id);

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/devices");
}

export async function pushMdmRestrictionsAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");

  await pushRestrictions(deviceId, admin.id);

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/devices");
}

export async function clearPendingMdmCommandsAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");

  await clearPendingCommands(deviceId, admin.id);

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/devices");
}

export async function refreshMdmDeviceInfoAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");

  await refreshDeviceInfo(deviceId, admin.id);

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/devices");
}

export async function checkMdmEnrollmentAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const candidate = parseMdmCandidate(formData.get("candidate"));
  const result = await completeEnrollmentSetup({
    actorId: admin.id,
    candidate,
    deviceId,
  });
  const query = new URLSearchParams({
    setup: result.matched ? (result.complete ? "complete" : "error") : "waiting",
    tab: "profile",
  });

  if (!result.matched || !result.complete) {
    query.set("message", result.message);
  }

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/devices");
  redirect(`/admin/devices/${deviceId}?${query.toString()}`);
}

export async function pushDnsProfileAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const query = new URLSearchParams({
    tab: "profile",
  });

  try {
    const result = await pushManagedDnsProfile({
      actorId: admin.id,
      deviceId,
    });

    if (!result.ok) {
      query.set("dnsProfile", "error");
      query.set("message", result.message);
    } else {
      query.set("dnsProfile", "queued");
      query.set(
        "message",
        "DNS profile queued. Confirm activation with fresh nginx or Blocky DNS logs.",
      );
      query.set("serverUrl", result.serverUrl);
    }
  } catch (error) {
    query.set("dnsProfile", "error");
    query.set(
      "message",
      error instanceof Error ? error.message : "DNS profile could not be pushed.",
    );
  }

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/devices");
  redirect(`/admin/devices/${deviceId}?${query.toString()}`);
}

export async function createManualDnsProfileAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const query = new URLSearchParams({
    dnsProfile: "manual-created",
    tab: "profile",
  });

  try {
    const result = await createDeviceProfileRecord({
      actorId: admin.id,
      deviceId,
    });

    if (result.generated.dohUrl) {
      query.set("serverUrl", result.generated.dohUrl);
    }
  } catch (error) {
    query.set("dnsProfile", "error");
    query.set(
      "message",
      error instanceof Error
        ? error.message
        : "Manual DNS profile could not be generated.",
    );
  }

  revalidatePath(`/admin/devices/${deviceId}`);
  redirect(`/admin/devices/${deviceId}?${query.toString()}`);
}

export async function refreshDnsProfileCommandStatusAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const query = new URLSearchParams({
    tab: "profile",
  });

  try {
    const result = await refreshInstallProfileCommandStatuses({
      actorId: admin.id,
      deviceId,
    });

    query.set("dnsProfile", "status");
    query.set("message", result.message);
  } catch (error) {
    query.set("dnsProfile", "error");
    query.set(
      "message",
      error instanceof Error
        ? error.message
        : "DNS command status could not be refreshed.",
    );
  }

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/devices");
  redirect(`/admin/devices/${deviceId}?${query.toString()}`);
}

export async function decodeLatestDnsProfilePayloadAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const query = new URLSearchParams({
    tab: "profile",
  });

  try {
    const result = await decodeLatestDnsProfilePayload({
      actorId: admin.id,
      deviceId,
    });

    query.set("dnsProfile", result.ok ? "decoded" : "error");
    query.set("message", result.message);

    if (result.localServerUrl) {
      query.set("serverUrl", result.localServerUrl);
    }
  } catch (error) {
    query.set("dnsProfile", "error");
    query.set(
      "message",
      error instanceof Error
        ? error.message
        : "DNS profile payload could not be decoded.",
    );
  }

  revalidatePath(`/admin/devices/${deviceId}`);
  redirect(`/admin/devices/${deviceId}?${query.toString()}`);
}

export async function cleanupPhoneFilterCategoryBlocklistsAction() {
  const admin = await requireRole(Role.ADMIN);
  const result = await cleanupPhoneFilterCategoryChunkBlocklists();

  await logAudit({
    actorId: admin.id,
    action: "ADGUARD_CLEANUP_PHONEFILTER_CATEGORY_CHUNK_BLOCKLISTS",
    targetType: "DNS",
    metadata: result,
  });

  revalidatePath("/admin/dns");
  revalidatePath("/admin/devices");
}

export async function clearOldCategoryCacheAction() {
  const admin = await requireRole(Role.ADMIN);
  const [domainCache, sources] = await prisma.$transaction([
    prisma.categoryDomainCache.deleteMany(),
    prisma.categoryBlocklistSource.updateMany({
      data: {
        contentHash: null,
        domainCount: 0,
        lastFetchedAt: null,
      },
    }),
  ]);

  await prisma.filterCategory.updateMany({
    data: {
      cachedDomainCount: 0,
      lastSyncedAt: null,
    },
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_CLEAR_OLD_CATEGORY_CACHE",
    targetType: "DNS",
    metadata: {
      deletedDomainCacheRows: domainCache.count,
      resetSources: sources.count,
    },
  });

  revalidatePath("/admin/dns");
  revalidatePath("/admin/devices");
}

export async function runPendingSyncJobsAction() {
  const admin = await requireRole(Role.ADMIN);
  const result = await processPendingBackgroundJobs({ limit: 3 });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_RUN_PENDING_BACKGROUND_JOBS",
    targetType: "BACKGROUND_JOB",
    metadata: result,
  });

  revalidatePath("/admin/dns");
  revalidatePath("/admin/devices");
  revalidatePath("/user");
}

export async function enableDeviceCategoryAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const categoryKey = requiredString(formData.get("categoryKey"), "Category");
  const { blocklistUrls, category, definition } =
    await getFilterCategoryForPolicy(categoryKey);
  const now = new Date();
  const note = categoryRuleNote(category.key);

  await prisma.deviceCategoryPolicy.upsert({
    where: {
      deviceId_categoryId: {
        categoryId: category.id,
        deviceId,
      },
    },
    update: {
      blocklistUrls,
      categoryName: definition.name,
      createdById: admin.id,
      enabled: true,
      enforcementMode: CategoryEnforcementMode.PER_CLIENT_RULES,
      lastSyncedAt: now,
      syncMessage: null,
      syncedToAdGuard: false,
    },
    create: {
      blocklistUrls,
      categoryId: category.id,
      categoryName: definition.name,
      createdById: admin.id,
      deviceId,
      enabled: true,
      enforcementMode: CategoryEnforcementMode.PER_CLIENT_RULES,
      lastSyncedAt: now,
      syncedToAdGuard: false,
    },
  });

  await prisma.websitePolicyRule.deleteMany({
    where: {
      deviceId,
      note,
      scope: WebsitePolicyScope.DEVICE,
      source: WebsitePolicySource.SYSTEM,
    },
  });

  const syncResult = await syncDnsProviderForDevice(deviceId, admin.id);

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_ENABLE_DEVICE_CATEGORY",
    targetType: "DEVICE",
    targetId: deviceId,
    metadata: jsonInput({
      category: category.key,
      blocklistUrls,
      note,
      syncResult,
    }),
  });

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/dns");
}

export async function disableDeviceCategoryAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const categoryKey = requiredString(formData.get("categoryKey"), "Category");

  if (REQUIRED_CATEGORY_KEYS.includes(categoryKey)) {
    throw new Error("Required safety categories cannot be disabled.");
  }

  const category = await prisma.filterCategory.findUniqueOrThrow({
    where: { key: categoryKey },
  });
  const note = categoryRuleNote(category.key);

  await prisma.deviceCategoryPolicy.upsert({
    where: {
      deviceId_categoryId: {
        categoryId: category.id,
        deviceId,
      },
    },
    update: {
      blocklistUrls: [],
      categoryName: category.name,
      enabled: false,
      enforcementMode: CategoryEnforcementMode.PER_CLIENT_RULES,
      lastSyncedAt: new Date(),
      syncMessage: null,
      syncedToAdGuard: false,
    },
    create: {
      blocklistUrls: [],
      categoryId: category.id,
      categoryName: category.name,
      createdById: admin.id,
      deviceId,
      enabled: false,
      enforcementMode: CategoryEnforcementMode.PER_CLIENT_RULES,
      lastSyncedAt: new Date(),
      syncedToAdGuard: false,
    },
  });

  await prisma.websitePolicyRule.deleteMany({
    where: {
      deviceId,
      note,
      scope: WebsitePolicyScope.DEVICE,
      source: WebsitePolicySource.SYSTEM,
    },
  });

  const syncResult = await syncDnsProviderForDevice(deviceId, admin.id);

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_DISABLE_DEVICE_CATEGORY",
    targetType: "DEVICE",
    targetId: deviceId,
    metadata: jsonInput({ category: category.key, note, syncResult }),
  });

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/dns");
}

export async function createWebsiteRequestFromLogAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const domain = normalizeDomain(requiredString(formData.get("domain"), "Domain"));
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: deviceId },
  });

  await createWebsiteAccessRequest({
    actorId: admin.id,
    deviceId,
    domain,
    reason: "Created by admin from device DNS logs.",
    userId: device.ownerUserId,
  });

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_CREATE_WEBSITE_REQUEST_FROM_LOG",
    targetType: "WEBSITE",
    metadata: { deviceId, domain },
  });

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/admin/requests");
  revalidatePath("/user");
}

export async function updateWebsitePolicyRuleAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const ruleId = requiredString(formData.get("ruleId"), "Rule");
  const existing = await prisma.websitePolicyRule.findUniqueOrThrow({
    where: { id: ruleId },
  });
  const domain = normalizeDomain(optionalString(formData.get("domain")) ?? existing.domain);
  const scope = websitePolicyScopeFromForm(formData.get("scope") ?? existing.scope);
  const action = websitePolicyActionFromForm(formData.get("action") ?? existing.action);
  const userId =
    scope === WebsitePolicyScope.USER
      ? requiredString(formData.get("userId") ?? existing.userId, "User")
      : null;
  const deviceId =
    scope === WebsitePolicyScope.DEVICE
      ? requiredString(formData.get("deviceId") ?? existing.deviceId, "Device")
      : null;
  const note = optionalString(formData.get("note"));

  const rule = await prisma.websitePolicyRule.update({
    where: { id: ruleId },
    data: {
      action,
      deviceId,
      domain,
      note,
      scope,
      userId,
    },
  });

  if (existing.deviceId) {
    await reconcileWebsitePolicyForDeviceDomain(
      existing.deviceId,
      existing.domain,
      admin.id,
    );
  }
  if (deviceId) {
    await reconcileWebsitePolicyForDeviceDomain(deviceId, domain, admin.id);
  }
  if (domain !== existing.domain && existing.deviceId && existing.deviceId !== deviceId) {
    await reconcileWebsitePolicyForDeviceDomain(existing.deviceId, domain, admin.id);
  }
  await syncAllDnsProviderPolicies(admin.id);

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_UPDATE_WEBSITE_POLICY_RULE",
    targetType: "WEBSITE_POLICY_RULE",
    targetId: rule.id,
    metadata: { action, domain, scope, userId, deviceId, note },
  });

  revalidatePath("/admin/websites");
  revalidatePath("/admin/dns");
  revalidatePath("/admin/dns/blocklist");
  if (deviceId) {
    revalidatePath(`/admin/devices/${deviceId}`);
  }
  revalidatePath("/user");
}

export async function deleteWebsitePolicyRuleAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const ruleId = requiredString(formData.get("ruleId"), "Rule");
  const existing = await prisma.websitePolicyRule.findUniqueOrThrow({
    where: { id: ruleId },
  });

  await prisma.websitePolicyRule.delete({
    where: { id: ruleId },
  });
  if (existing.deviceId) {
    await reconcileWebsitePolicyForDeviceDomain(
      existing.deviceId,
      existing.domain,
      admin.id,
    );
  }
  await syncAllDnsProviderPolicies(admin.id);

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_DELETE_WEBSITE_POLICY_RULE",
    targetType: "WEBSITE_POLICY_RULE",
    targetId: ruleId,
    metadata: {
      action: existing.action,
      domain: existing.domain,
      scope: existing.scope,
    },
  });

  revalidatePath("/admin/websites");
  revalidatePath("/admin/dns");
  revalidatePath("/admin/dns/blocklist");
  if (existing.deviceId) {
    revalidatePath(`/admin/devices/${existing.deviceId}`);
  }
  revalidatePath("/user");
}

export async function syncAllWebsitePolicyRulesAction() {
  const admin = await requireRole(Role.ADMIN);

  await syncAllDnsProviderPolicies(admin.id);

  revalidatePath("/admin/websites");
  revalidatePath("/admin/dns");
  revalidatePath("/admin/dns/blocklist");
  revalidatePath("/user");
}

export async function syncAppDomainPoliciesAction() {
  const admin = await requireRole(Role.ADMIN);

  await ensureDefaultAppMetadataForAllApps();
  await syncAppDomainPolicies(admin.id);

  revalidatePath("/admin/apps");
  revalidatePath("/admin/dns");
  revalidatePath("/user");
}

export async function setAppDnsPolicyAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const appId = requiredString(formData.get("appId"), "App");
  const action = appDnsPolicyActionFromForm(formData.get("intent"));
  const scope = appTargetScopeFromForm(formData.get("scope"));
  const deviceId = requiredString(formData.get("deviceId"), "Device");

  if (scope !== WebsitePolicyScope.DEVICE) {
    throw new Error("Apps are managed per device through MDM. Select a device first.");
  }

  await setDeviceAppPolicyByMdm({
    actorId: admin.id,
    appId,
    deviceId,
    status:
      action === PolicyAction.ALLOW ? PolicyStatus.ALLOWED : PolicyStatus.BLOCKED,
  });

  revalidatePath("/admin/apps");
  revalidatePath("/admin/devices");
  if (deviceId) {
    revalidatePath(`/admin/devices/${deviceId}`);
  }
  revalidatePath("/admin/websites");
  revalidatePath("/admin/dns");
  revalidatePath("/user");
}

export async function updateDeviceAppPolicyAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const appId = requiredString(formData.get("appId"), "App");
  const status = requiredString(formData.get("status"), "Status") as PolicyStatus;

  if (status === PolicyStatus.ALLOWED) {
    await setDeviceAppPolicyByMdm({
      actorId: admin.id,
      appId,
      deviceId,
      status: PolicyStatus.ALLOWED,
    });
  } else if (status === PolicyStatus.BLOCKED || status === PolicyStatus.DENIED) {
    await setDeviceAppPolicyByMdm({
      actorId: admin.id,
      appId,
      deviceId,
      status,
    });
  } else {
    await prisma.deviceAppPolicy.upsert({
      where: { deviceId_appId: { deviceId, appId } },
      update: { status, updatedById: admin.id },
      create: { deviceId, appId, status, updatedById: admin.id },
    });
  }

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_UPDATE_DEVICE_APP_POLICY",
    targetType: "APP",
    targetId: appId,
    metadata: { deviceId, enforcement: "apple-mdm", status },
  });

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/user");
}

export async function updateDeviceWebsitePolicyAction(formData: FormData) {
  const admin = await requireRole(Role.ADMIN);
  const deviceId = requiredString(formData.get("deviceId"), "Device");
  const websiteId = requiredString(formData.get("websiteId"), "Website");
  const status = requiredString(formData.get("status"), "Status") as PolicyStatus;
  const website = await prisma.website.findUniqueOrThrow({ where: { id: websiteId } });

  if (status === PolicyStatus.ALLOWED) {
    await allowDomainForDevice(deviceId, website.domain, admin.id);
  } else if (status === PolicyStatus.BLOCKED || status === PolicyStatus.DENIED) {
    await blockDomainForDevice(deviceId, website.domain, admin.id);
    if (status === PolicyStatus.DENIED) {
      await prisma.deviceWebsitePolicy.update({
        where: { deviceId_websiteId: { deviceId, websiteId } },
        data: { status: PolicyStatus.DENIED },
      });
    }
  } else {
    await prisma.deviceWebsitePolicy.upsert({
      where: { deviceId_websiteId: { deviceId, websiteId } },
      update: { status, updatedById: admin.id },
      create: { deviceId, websiteId, status, updatedById: admin.id },
    });
  }

  await logAudit({
    actorId: admin.id,
    action: "ADMIN_UPDATE_DEVICE_WEBSITE_POLICY",
    targetType: "WEBSITE",
    targetId: websiteId,
    metadata: { deviceId, status },
  });

  revalidatePath(`/admin/devices/${deviceId}`);
  revalidatePath("/user");
}
