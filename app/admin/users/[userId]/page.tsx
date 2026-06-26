import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Laptop,
  Plus,
  Smartphone,
  Tablet,
} from "lucide-react";
import { AddDeviceForm } from "@/components/admin/add-device-form";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { PolicyChangeStatus, Role } from "@/generated/prisma/client";
import { deviceTypeLabel, syncStatusLabel } from "@/lib/device-display";
import { prisma } from "@/lib/prisma";
import { cn, formatDate } from "@/lib/utils";

function deviceIcon(type: string) {
  if (type === "iPad") {
    return Tablet;
  }

  if (type === "Mac") {
    return Laptop;
  }

  return Smartphone;
}

function syncBadgeClass(status?: PolicyChangeStatus | null) {
  if (status === PolicyChangeStatus.SENT || status === PolicyChangeStatus.MOCK_SENT) {
    return "border border-emerald-200 bg-emerald-50 text-emerald-700";
  }

  if (status === PolicyChangeStatus.FAILED) {
    return "border border-rose-200 bg-rose-50 text-rose-700";
  }

  if (status === PolicyChangeStatus.QUEUED) {
    return "border border-amber-200 bg-amber-50 text-amber-800";
  }

  return "border border-slate-200 bg-white/70 text-slate-700";
}

export default async function AdminUserDevicesPage({
  params,
  searchParams,
}: {
  params: Promise<{ userId: string }>;
  searchParams?: Promise<{ addDevice?: string }>;
}) {
  const { userId } = await params;
  const query = await searchParams;
  const [user, allUsers, allDevices] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        devices: {
          include: {
            dnsPolicyChanges: {
              orderBy: { createdAt: "desc" },
              take: 1,
            },
          },
          orderBy: { createdAt: "desc" },
        },
      },
    }),
    prisma.user.findMany({
      where: { isActive: true, role: Role.USER },
      orderBy: { displayName: "asc" },
    }),
    prisma.device.findMany({
      select: { deviceCode: true },
    }),
  ]);

  return (
    <div className="space-y-6">
      <section className="glass-shell rounded-lg p-5">
        <Link
          href="/admin/users"
          className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "mb-4")}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Users
        </Link>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="text-sm font-medium text-slate-600">User devices</p>
            <h1 className="mt-1 text-3xl font-semibold text-slate-950">
              {user.displayName}
            </h1>
            <p className="mt-2 text-sm text-slate-600">{user.email}</p>
          </div>
          <Link
            href={`/admin/devices?ownerUserId=${user.id}&addDevice=1`}
            className={cn(buttonVariants({ variant: "default" }))}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add Device
          </Link>
        </div>
      </section>

      {query?.addDevice === "1" ? (
        <Card>
          <CardHeader>
            <CardTitle>Add device for {user.displayName}</CardTitle>
            <CardDescription>
              Choose the device type. PhoneFilter will generate the device code,
              platform, DNS identity, and enrollment profile.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AddDeviceForm
              existingCodes={allDevices.map((device) => device.deviceCode)}
              ownerUserId={user.id}
              users={allUsers.map((item) => ({
                displayName: item.displayName,
                id: item.id,
              }))}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Devices</CardTitle>
          <CardDescription>
            Select a device before managing apps, websites, categories, DNS logs,
            profiles, or settings.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {user.devices.map((device) => {
              const syncStatus = device.dnsPolicyChanges[0]?.status;
              const type = deviceTypeLabel(device);
              const Icon = deviceIcon(type);

              return (
                <Link
                  key={device.id}
                  href={`/admin/devices/${device.id}`}
                  className="rounded-lg border border-white/60 bg-white/55 p-4 shadow-sm transition hover:-translate-y-0.5 hover:bg-white/75"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="truncate text-base font-semibold text-slate-950">
                        {device.deviceName}
                      </h2>
                      <p className="mt-1 text-sm text-slate-600">{device.platform}</p>
                    </div>
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-slate-950 text-white">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </div>
                  </div>

                  <div className="mt-4 grid gap-3 text-sm">
                    <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                      <p className="text-xs font-semibold uppercase text-slate-500">
                        Device Code
                      </p>
                      <p className="mt-1 break-all font-medium text-slate-950">
                        {device.deviceCode}
                      </p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                        <p className="text-xs font-semibold uppercase text-slate-500">
                          Device Type
                        </p>
                        <p className="mt-1 font-medium text-slate-950">{type}</p>
                      </div>
                      <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                        <p className="text-xs font-semibold uppercase text-slate-500">
                          Sync Status
                        </p>
                        <Badge className={cn("mt-1", syncBadgeClass(syncStatus))}>
                          {syncStatusLabel(syncStatus)}
                        </Badge>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <Badge className="border border-white/70 bg-white/70 text-slate-700">
                      {device.mdmEnrolled ? "MDM enrolled" : "MDM not enrolled"}
                    </Badge>
                    <Badge className="border border-white/70 bg-white/70 text-slate-700">
                      {device.supervised ? "Supervised" : "Not supervised"}
                    </Badge>
                    <Badge className="border border-white/70 bg-white/70 text-slate-700">
                      {device.blockyInstanceHostname
                        ? "Blocky hostname ready"
                        : "Blocky hostname pending"}
                    </Badge>
                    {syncStatus === PolicyChangeStatus.FAILED ? (
                      <CircleAlert className="h-4 w-4 text-rose-600" aria-hidden="true" />
                    ) : syncStatus === PolicyChangeStatus.SENT ||
                      syncStatus === PolicyChangeStatus.MOCK_SENT ? (
                      <CheckCircle2
                        className="h-4 w-4 text-emerald-600"
                        aria-hidden="true"
                      />
                    ) : (
                      <Clock3 className="h-4 w-4 text-slate-500" aria-hidden="true" />
                    )}
                    <span>{device.blockyInstanceHostname ?? device.deviceCode}</span>
                    <span>Updated {formatDate(device.updatedAt)}</span>
                  </div>
                </Link>
              );
            })}
          </div>

          {user.devices.length === 0 ? (
            <div className="rounded-lg border border-white/60 bg-white/55 p-8 text-center">
              <p className="font-semibold text-slate-950">No devices yet</p>
              <p className="mt-2 text-sm text-slate-600">
                Add a device for this user to begin management.
              </p>
              <Link
                href={`/admin/devices?ownerUserId=${user.id}&addDevice=1`}
                className={cn(buttonVariants({ variant: "default" }), "mt-4")}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add Device
              </Link>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
