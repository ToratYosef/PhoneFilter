"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { DnsStatus } from "@/generated/prisma/client";
import { classifyBlockedDomain } from "@/lib/dns/classify-domain";
import { prisma } from "@/lib/prisma";
import { normalizeDomain, requiredString } from "@/lib/utils";
import { createWebsiteAccessRequest } from "@/lib/website-requests";

async function findBlockedDevice(input: {
  client?: string;
  deviceCode?: string;
}) {
  if (input.deviceCode) {
    const byDeviceCode = await prisma.device.findUnique({
      where: { deviceCode: input.deviceCode },
    });

    if (byDeviceCode) {
      return byDeviceCode;
    }
  }

  if (input.client) {
    return prisma.device.findFirst({
      where: {
        OR: [
          { adguardClientId: input.client },
          { adguardClientName: input.client },
          { deviceCode: input.client },
        ],
      },
    });
  }

  return null;
}

export async function requestBlockedPageAccess(formData: FormData) {
  const domain = normalizeDomain(requiredString(formData.get("domain"), "Domain"));
  const deviceCode = String(formData.get("deviceCode") ?? "").trim();
  const client = String(formData.get("client") ?? "").trim();
  const rawReason = String(formData.get("reason") ?? "").trim();
  const classification = classifyBlockedDomain(domain, rawReason);
  const query = new URLSearchParams({
    domain,
    ...(deviceCode ? { deviceCode } : {}),
    ...(client ? { client } : {}),
    ...(rawReason ? { reason: rawReason } : {}),
  });

  if (!classification.isRequestable) {
    query.set("error", "not_requestable");
    redirect(`/blocked?${query.toString()}`);
  }

  const device = await findBlockedDevice({ client, deviceCode });

  if (!device) {
    query.set("error", "device");
    redirect(`/blocked?${query.toString()}`);
  }

  await prisma.dnsQuery.create({
    data: {
      blockReason: classification.blockReason,
      clientName: client || device.deviceCode,
      deviceCode: device.deviceCode,
      deviceId: device.id,
      domain,
      isRequestable: classification.isRequestable,
      isUserFacing: classification.isUserFacing,
      reason: rawReason || "PhoneFilter block page",
      status: DnsStatus.BLOCKED,
    },
  });

  await createWebsiteAccessRequest({
    deviceId: device.id,
    domain,
    reason: "Requested from PhoneFilter block page.",
    userId: device.ownerUserId,
  });

  revalidatePath("/admin/website-requests");
  revalidatePath("/admin/requests");
  revalidatePath("/user");
  query.set("sent", "1");
  redirect(`/blocked?${query.toString()}`);
}
