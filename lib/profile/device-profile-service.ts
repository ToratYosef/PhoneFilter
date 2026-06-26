import { DeviceProfileType, DeviceSetupStatus } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { shouldPreserveCompletedSetup } from "@/lib/device-setup-status";
import {
  generateDeviceProfile,
  generateMdmEnrollmentProfile,
} from "@/lib/profile/mobileconfig";
import { prisma } from "@/lib/prisma";

export async function createDeviceProfileRecord(input: {
  actorId?: string | null;
  deviceId: string;
}) {
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: input.deviceId },
  });
  const generated = generateDeviceProfile(device);
  const previous = await prisma.deviceProfile.findFirst({
    where: { deviceId: device.id },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const profile = await prisma.deviceProfile.create({
    data: {
      deviceId: device.id,
      profileType: DeviceProfileType.DNS_WEBCLIP_HELPER,
      profileIdentifier: generated.profileIdentifier,
      profileName: generated.profileName,
      profileXml: generated.profileXml,
      version: (previous?.version ?? 0) + 1,
    },
  });

  await logAudit({
    actorId: input.actorId ?? undefined,
    action: "ADMIN_CREATE_DEVICE_PROFILE",
    targetType: "DEVICE_PROFILE",
    targetId: profile.id,
    metadata: {
      deviceCode: device.deviceCode,
      deviceId: device.id,
      dohClientId: generated.dohClientId,
      dohUrl: generated.dohUrl,
      dnsMode: generated.dnsMode,
      dnsPayloadIncluded: generated.dnsPayloadIncluded,
      publicUrl: generated.publicUrl,
    },
  });

  return { generated, profile };
}

export async function createMdmEnrollmentProfileRecord(input: {
  actorId?: string | null;
  deviceId: string;
}) {
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: input.deviceId },
  });
  const generated = await generateMdmEnrollmentProfile(device);
  const previous = await prisma.deviceProfile.findFirst({
    where: {
      deviceId: device.id,
      profileType: DeviceProfileType.MDM_ENROLLMENT,
    },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const profile = await prisma.deviceProfile.create({
    data: {
      deviceId: device.id,
      profileIdentifier: generated.profileIdentifier,
      profileName: generated.profileName,
      profileType: DeviceProfileType.MDM_ENROLLMENT,
      profileXml: generated.profileXml,
      version: (previous?.version ?? 0) + 1,
    },
  });

  if (!shouldPreserveCompletedSetup(device)) {
    await prisma.device.update({
      where: { id: device.id },
      data: { setupStatus: DeviceSetupStatus.NEEDS_ENROLLMENT_PROFILE },
    });
  }

  await logAudit({
    actorId: input.actorId ?? undefined,
    action: "ADMIN_CREATE_MDM_ENROLLMENT_PROFILE",
    targetType: "DEVICE_PROFILE",
    targetId: profile.id,
    metadata: {
      checkInUrl: generated.checkInUrl,
      deviceCode: device.deviceCode,
      deviceId: device.id,
      identityPayloadType: generated.identityPayloadType,
      profileType: DeviceProfileType.MDM_ENROLLMENT,
      serverUrl: generated.serverUrl,
      sourceUrl: generated.sourceUrl,
      warnings: generated.warnings,
    },
  });

  return { generated, profile };
}
