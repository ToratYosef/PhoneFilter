import {
  MdmCommandStatus,
  MdmCommandType,
  MdmEnrollmentStatus,
  type Prisma,
  type Device,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { sendMdmPush } from "@/lib/mdm/push";

type MdmDeviceCapability = {
  active: boolean;
  reason: string | null;
};

export function mdmDeviceCapability(
  device: Pick<
    Device,
    "mdmEnrolled" | "supervised" | "deviceToken" | "pushMagic" | "mdmToken" | "mdmPushMagic"
  >,
): MdmDeviceCapability {
  if (!device.mdmEnrolled) {
    return {
      active: false,
      reason: "Requires supervised MDM enrollment",
    };
  }

  if (!device.supervised) {
    return {
      active: false,
      reason: "Requires supervised MDM enrollment",
    };
  }

  if (!(device.deviceToken || device.mdmToken) || !(device.pushMagic || device.mdmPushMagic)) {
    return {
      active: false,
      reason: "MDM enrollment is missing APNs push state",
    };
  }

  return { active: true, reason: null };
}

export async function queueMdmCommand(input: {
  deviceId: string;
  payload: Prisma.InputJsonValue;
  type: MdmCommandType;
}) {
  return prisma.mdmCommand.create({
    data: {
      commandUuid: crypto.randomUUID(),
      deviceId: input.deviceId,
      payload: input.payload,
      type: input.type,
    },
  });
}

export async function sendQueuedMdmCommand(commandId: string) {
  const command = await prisma.mdmCommand.findUniqueOrThrow({
    where: { id: commandId },
    include: { device: true },
  });
  const capability = mdmDeviceCapability(command.device);

  if (!capability.active) {
    await prisma.mdmCommand.update({
      where: { id: command.id },
      data: {
        error: capability.reason,
        status: MdmCommandStatus.QUEUED,
      },
    });
    await prisma.device.update({
      where: { id: command.deviceId },
      data: { mdmStatus: MdmEnrollmentStatus.NEEDS_SUPERVISION },
    });

    return { ok: false as const, reason: capability.reason };
  }

  const result = await sendMdmPush(command.device);

  if (!result.ok) {
    await prisma.mdmCommand.update({
      where: { id: command.id },
      data: {
        error: result.error,
        status: MdmCommandStatus.ERROR,
      },
    });
    await prisma.device.update({
      where: { id: command.deviceId },
      data: { mdmStatus: MdmEnrollmentStatus.ERROR },
    });

    return { ok: false as const, reason: result.error };
  }

  await prisma.$transaction([
    prisma.mdmCommand.update({
      where: { id: command.id },
      data: {
        error: null,
        sentAt: result.sentAt,
        status: MdmCommandStatus.SENT,
      },
    }),
    prisma.device.update({
      where: { id: command.deviceId },
      data: {
        lastMdmPush: result.sentAt,
        mdmStatus: MdmEnrollmentStatus.ENROLLED,
      },
    }),
  ]);

  return { ok: true as const };
}
