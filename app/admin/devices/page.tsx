import Link from "next/link";
import { Laptop, Search, Smartphone, Tablet } from "lucide-react";
import { AddDeviceForm } from "@/components/admin/add-device-form";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { Badge } from "@/components/ui/badge";
import { PolicyChangeStatus, Role } from "@/generated/prisma/client";
import { deviceTypeLabel, syncStatusLabel } from "@/lib/device-display";
import { prisma } from "@/lib/prisma";
import { cn } from "@/lib/utils";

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

export default async function AdminDevicesPage({
  searchParams,
}: {
  searchParams?: Promise<{ addDevice?: string; ownerUserId?: string; q?: string }>;
}) {
  const params = await searchParams;
  const search = params?.q?.trim().toLowerCase() ?? "";
  const [devices, users] = await Promise.all([
    prisma.device.findMany({
      include: {
        owner: true,
        dnsPolicyChanges: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
        _count: {
          select: {
            appPolicies: true,
            websitePolicies: true,
            dnsQueries: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.user.findMany({
      where: { role: Role.USER, isActive: true },
      orderBy: { displayName: "asc" },
    }),
  ]);
  const existingCodes = devices.map((device) => device.deviceCode);
  const filteredDevices = search
    ? devices.filter((device) =>
        [
          device.deviceName,
          device.deviceCode,
          device.owner.displayName,
          device.owner.email,
          device.blockyClientName,
          device.blockyInstanceHostname,
        ]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(search)),
      )
    : devices;

  return (
    <div className="space-y-6">
      <section className="glass-shell rounded-lg p-5">
        <p className="text-sm font-medium text-slate-600">Device selection</p>
        <h1 className="mt-1 text-3xl font-semibold text-slate-950">Devices</h1>
        <p className="mt-2 max-w-2xl text-sm text-slate-600">
          Choose a device first. Every policy surface opens inside the selected
          device: overview, apps, websites, categories, DNS logs, MDM, profile, and
          settings.
        </p>
      </section>

      <section className="grid gap-4 xl:grid-cols-[380px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Add device</CardTitle>
            <CardDescription>
              Pick an owner and device type. The owner is preselected when launched
              from a user card.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AddDeviceForm
              existingCodes={existingCodes}
              ownerUserId={params?.ownerUserId}
              users={users.map((user) => ({
                displayName: user.displayName,
                id: user.id,
              }))}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Device picker</CardTitle>
            <CardDescription>
              Open a device to manage apps, websites, categories, DNS logs, profile,
              MDM, and settings.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form action="/admin/devices" className="grid gap-3 sm:grid-cols-[1fr_auto]">
              <Input
                name="q"
                defaultValue={params?.q ?? ""}
                placeholder="Search device, code, owner, or DNS client"
              />
              <Button variant="secondary" type="submit">
                <Search className="h-4 w-4" aria-hidden="true" />
                Search
              </Button>
            </form>
            <div className="grid gap-4 md:grid-cols-2">
              {filteredDevices.map((device) => {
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
                        <p className="mt-1 text-sm text-slate-600">
                          {device.owner.displayName} · {device.owner.email}
                        </p>
                      </div>
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-slate-950 text-white">
                        <Icon className="h-5 w-5" aria-hidden="true" />
                      </div>
                    </div>

                    <div className="mt-4 grid gap-3 sm:grid-cols-2">
                      <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                        <p className="text-xs font-semibold uppercase text-slate-500">
                          Platform
                        </p>
                        <p className="mt-1 font-medium text-slate-950">
                          {device.platform}
                        </p>
                      </div>
                      <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                        <p className="text-xs font-semibold uppercase text-slate-500">
                          Device Type
                        </p>
                        <p className="mt-1 font-medium text-slate-950">{type}</p>
                      </div>
                      <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                        <p className="text-xs font-semibold uppercase text-slate-500">
                          Device Code
                        </p>
                        <p className="mt-1 break-all font-medium text-slate-950">
                          {device.deviceCode}
                        </p>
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

                    <div className="mt-4 flex flex-wrap gap-2">
                      <Badge className="border border-white/70 bg-white/70 text-slate-700">
                        {device.status}
                      </Badge>
                      <Badge className="border border-white/70 bg-white/70 text-slate-700">
                        {device._count.appPolicies} apps
                      </Badge>
                      <Badge className="border border-white/70 bg-white/70 text-slate-700">
                        {device._count.websitePolicies} websites
                      </Badge>
                      <Badge className="border border-white/70 bg-white/70 text-slate-700">
                        {device.blockyInstanceHostname
                          ? "Blocky hostname ready"
                          : "Blocky hostname pending"}
                      </Badge>
                      <Badge className="border border-white/70 bg-white/70 text-slate-700">
                        {device.mdmEnrolled ? "MDM enrolled" : "MDM not enrolled"}
                      </Badge>
                      <Badge className="border border-white/70 bg-white/70 text-slate-700">
                        {device.supervised ? "Supervised" : "Not supervised"}
                      </Badge>
                    </div>
                  </Link>
                );
              })}
            </div>
            {filteredDevices.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-500">
                No devices matched your search.
              </p>
            ) : null}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
