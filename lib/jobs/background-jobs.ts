import {
  BackgroundJobStatus,
  BackgroundJobType,
  type BackgroundJob,
  type Prisma,
} from "@/generated/prisma/client";
import { REQUIRED_CATEGORY_KEYS } from "@/lib/dns/filter-categories";
import { getDnsProvider } from "@/lib/dns/provider";
import { prisma } from "@/lib/prisma";
import { enableCategoryForDevice } from "@/lib/user-setup-service";

function jsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

export async function enqueueUserSetupSyncJob(input: {
  categoryKeys: string[];
  deviceId: string;
  websiteRuleCount: number;
}) {
  return enqueueDnsConfigSyncJob(input);
}

export async function enqueueDnsConfigSyncJob(input: {
  categoryKeys?: string[];
  deviceId: string;
  websiteRuleCount?: number;
}) {
  const existing = await prisma.backgroundJob.findFirst({
    where: {
      deviceId: input.deviceId,
      status: { in: [BackgroundJobStatus.QUEUED, BackgroundJobStatus.RUNNING] },
      type: BackgroundJobType.DNS_CONFIG_SYNC,
    },
    orderBy: { createdAt: "desc" },
  });

  if (existing) {
    return existing;
  }

  return prisma.backgroundJob.create({
    data: {
      deviceId: input.deviceId,
      payload: jsonInput({
        categoryKeys: input.categoryKeys ?? [],
        websiteRuleCount: input.websiteRuleCount ?? 0,
      }),
      status: BackgroundJobStatus.QUEUED,
      type: BackgroundJobType.DNS_CONFIG_SYNC,
    },
  });
}

async function runDnsConfigSyncJob(job: BackgroundJob) {
  if (!job.deviceId) {
    throw new Error(`${job.type} job is missing deviceId.`);
  }

  const device = await prisma.device.findUniqueOrThrow({
    where: { id: job.deviceId },
    select: {
      id: true,
      ownerUserId: true,
    },
  });

  for (const categoryKey of REQUIRED_CATEGORY_KEYS) {
    await enableCategoryForDevice({
      categoryKey,
      createdById: device.ownerUserId,
      deviceId: device.id,
    });
  }

  const provider = getDnsProvider();

  await provider.ensureClient(device.id);
  await provider.syncDevice(device.id, device.ownerUserId);
}

async function processJob(job: BackgroundJob) {
  switch (job.type) {
    case BackgroundJobType.DNS_CONFIG_SYNC:
    case BackgroundJobType.USER_SETUP_SYNC:
      await runDnsConfigSyncJob(job);
      return;
    default:
      throw new Error(`Unsupported background job type: ${job.type}`);
  }
}

export async function processPendingBackgroundJobs(input: { limit?: number } = {}) {
  const limit = Math.max(1, Math.min(input.limit ?? 3, 10));
  const processed: Array<{
    error?: string;
    id: string;
    status: BackgroundJobStatus;
    type: BackgroundJobType;
  }> = [];

  for (let index = 0; index < limit; index += 1) {
    const nextJob = await prisma.backgroundJob.findFirst({
      where: { status: BackgroundJobStatus.QUEUED },
      orderBy: { createdAt: "asc" },
    });

    if (!nextJob) {
      break;
    }

    const job = await prisma.backgroundJob.update({
      where: { id: nextJob.id },
      data: {
        attempts: { increment: 1 },
        error: null,
        startedAt: new Date(),
        status: BackgroundJobStatus.RUNNING,
      },
    });

    try {
      await processJob(job);
      const completed = await prisma.backgroundJob.update({
        where: { id: job.id },
        data: {
          completedAt: new Date(),
          error: null,
          status: BackgroundJobStatus.COMPLETE,
        },
      });
      processed.push({
        id: completed.id,
        status: completed.status,
        type: completed.type,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed = await prisma.backgroundJob.update({
        where: { id: job.id },
        data: {
          completedAt: new Date(),
          error: message,
          status: BackgroundJobStatus.FAILED,
        },
      });
      processed.push({
        error: message,
        id: failed.id,
        status: failed.status,
        type: failed.type,
      });
    }
  }

  return {
    processed,
    processedCount: processed.length,
  };
}
