import { NextResponse } from "next/server";
import {
  DeviceProfileType,
  DeviceSetupStatus,
  Role,
} from "@/generated/prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { shouldPreserveCompletedSetup } from "@/lib/device-setup-status";
import { enrollmentMobileconfigFilename } from "@/lib/profile/mobileconfig";
import { prisma } from "@/lib/prisma";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ deviceId: string }> },
) {
  const user = await getCurrentUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { deviceId } = await params;
  const device = await prisma.device.findUnique({
    where: { id: deviceId },
    include: {
      profiles: {
        where: { profileType: DeviceProfileType.MDM_ENROLLMENT },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });

  if (!device) {
    return NextResponse.json({ error: "Device not found" }, { status: 404 });
  }

  if (user.role !== Role.ADMIN && device.ownerUserId !== user.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const profile = device.profiles[0];

  if (!profile) {
    return NextResponse.json(
      { error: "Enrollment profile not generated" },
      { status: 404 },
    );
  }

  await prisma.deviceProfile.update({
    where: { id: profile.id },
    data: { downloadedAt: new Date() },
  });

  if (!shouldPreserveCompletedSetup(device)) {
    await prisma.device.update({
      where: { id: device.id },
      data: { setupStatus: DeviceSetupStatus.PROFILE_DOWNLOADED },
    });
  }

  return new NextResponse(profile.profileXml, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${enrollmentMobileconfigFilename(device.deviceCode)}"`,
      "Content-Type": "application/x-apple-aspen-config; charset=utf-8",
    },
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ deviceId: string }> }
) {
  return GET(request, context);
}
