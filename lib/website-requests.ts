import {
  DefaultPolicy,
  PolicyStatus,
  RequestStatus,
  RequestType,
} from "@/generated/prisma/client";
import { classifyBlockedDomain } from "@/lib/dns/classify-domain";
import { prisma } from "@/lib/prisma";
import { normalizeDomain } from "@/lib/utils";

function categoryForBlockReason(blockReason: string) {
  return blockReason
    .replace("CATEGORY_", "")
    .replace("USER_WEBSITE", "Website")
    .replace("ADMIN_DENYLIST", "Admin denylist")
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export async function createWebsiteAccessRequest(input: {
  actorId?: string | null;
  deviceId: string;
  domain: string;
  reason: string;
  userId: string;
}) {
  const normalizedDomain = normalizeDomain(input.domain);
  const classification = classifyBlockedDomain(normalizedDomain);

  if (!classification.isRequestable) {
    throw new Error(`${normalizedDomain} is not a requestable website block.`);
  }

  const website = await prisma.website.upsert({
    where: { domain: normalizedDomain },
    update: {},
    create: {
      category: categoryForBlockReason(classification.blockReason),
      defaultPolicy: DefaultPolicy.BLOCKED,
      description: `${normalizedDomain} website policy.`,
      domain: normalizedDomain,
    },
  });

  const existingPending = await prisma.accessRequest.findFirst({
    where: {
      deviceId: input.deviceId,
      status: RequestStatus.PENDING,
      type: RequestType.WEBSITE_REQUEST,
      userId: input.userId,
      websiteId: website.id,
    },
  });

  if (existingPending) {
    return { request: existingPending, website };
  }

  const [policy, request] = await prisma.$transaction([
    prisma.deviceWebsitePolicy.upsert({
      where: {
        deviceId_websiteId: {
          deviceId: input.deviceId,
          websiteId: website.id,
        },
      },
      update: {
        status: PolicyStatus.PENDING,
      },
      create: {
        deviceId: input.deviceId,
        status: PolicyStatus.PENDING,
        websiteId: website.id,
      },
    }),
    prisma.accessRequest.create({
      data: {
        deviceId: input.deviceId,
        reason: input.reason,
        status: RequestStatus.PENDING,
        type: RequestType.WEBSITE_REQUEST,
        userId: input.userId,
        websiteId: website.id,
      },
    }),
    prisma.auditLog.create({
      data: {
        action: "REQUEST_WEBSITE_ACCESS",
        actorId: input.actorId ?? input.userId,
        metadata: {
          blockReason: classification.blockReason,
          deviceId: input.deviceId,
          domain: normalizedDomain,
        },
        targetId: website.id,
        targetType: "WEBSITE",
      },
    }),
  ]);

  return { policy, request, website };
}
