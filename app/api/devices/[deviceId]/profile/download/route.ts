import { NextResponse } from "next/server";
import { DeviceProfileType, Role } from "@/generated/prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { mobileconfigFilename } from "@/lib/profile/mobileconfig";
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
        where: { profileType: DeviceProfileType.DNS_WEBCLIP_HELPER },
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
    return NextResponse.json({ error: "Profile not generated" }, { status: 404 });
  }

  await prisma.deviceProfile.update({
    where: { id: profile.id },
    data: { downloadedAt: new Date() },
  });

  return new NextResponse(profile.profileXml, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${mobileconfigFilename(device.deviceCode)}"`,
      "Content-Type": "application/x-apple-aspen-config; charset=utf-8",
    },
  });
}
