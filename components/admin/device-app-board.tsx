import Image from "next/image";
import type React from "react";
import { Check, X } from "lucide-react";
import {
  approveRequestAction,
  denyRequestAction,
  updateDeviceAppPolicyAction,
} from "@/app/actions/admin";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { StatusBadge } from "@/components/status-badge";
import { PolicyStatus } from "@/generated/prisma/client";

type AppBoardItem = {
  appStoreId?: string | null;
  bundleId: string;
  category: string;
  domainCount: number;
  id: string;
  iconUrl?: string | null;
  name: string;
  requestId?: string | null;
  requestReason?: string | null;
  status: "ALLOWED" | "BLOCKED" | "REQUESTED" | "PENDING" | "DENIED" | "UNSET";
};

function AppIdentity({ app }: { app: AppBoardItem }) {
  return (
    <div className="flex min-w-0 items-start gap-3">
      {app.iconUrl ? (
        <Image
          src={app.iconUrl}
          alt=""
          width={48}
          height={48}
          className="h-12 w-12 rounded-lg object-cover shadow-sm"
        />
      ) : (
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-950 text-xs font-bold text-white">
          {app.name.slice(0, 2).toUpperCase()}
        </div>
      )}
      <div className="min-w-0">
        <p className="truncate font-semibold text-slate-950">{app.name}</p>
        <p className="truncate text-sm text-slate-500">{app.bundleId}</p>
        <div className="mt-2 flex flex-wrap gap-1">
          <Badge className="border border-white/70 bg-white/70 text-slate-700">
            {app.category}
          </Badge>
          <Badge className="border border-white/70 bg-white/70 text-slate-700">
            {app.domainCount} domain{app.domainCount === 1 ? "" : "s"}
          </Badge>
          {app.appStoreId ? (
            <Badge className="border border-white/70 bg-white/70 text-slate-700">
              App Store {app.appStoreId}
            </Badge>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function PolicyActionForm({
  app,
  deviceId,
  status,
  variant,
}: {
  app: AppBoardItem;
  deviceId: string;
  status: typeof PolicyStatus.ALLOWED | typeof PolicyStatus.BLOCKED;
  variant: "success" | "secondary";
}) {
  return (
    <form action={updateDeviceAppPolicyAction}>
      <input type="hidden" name="deviceId" value={deviceId} />
      <input type="hidden" name="appId" value={app.id} />
      <input type="hidden" name="status" value={status} />
      <Button size="sm" variant={variant} type="submit">
        {status === PolicyStatus.ALLOWED ? (
          <Check className="h-4 w-4" aria-hidden="true" />
        ) : (
          <X className="h-4 w-4" aria-hidden="true" />
        )}
        {status === PolicyStatus.ALLOWED ? "Move to allowed" : "Move to blocked"}
      </Button>
    </form>
  );
}

function AppCard({
  app,
  children,
  mdmActive,
}: {
  app: AppBoardItem;
  children: React.ReactNode;
  mdmActive: boolean;
}) {
  const policyApplied =
    app.status === "ALLOWED" ||
    app.status === "BLOCKED" ||
    app.status === "DENIED" ||
    app.status === "UNSET";

  return (
    <div className="rounded-lg border border-white/70 bg-white/65 p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <AppIdentity app={app} />
        <StatusBadge status={app.status === "UNSET" ? PolicyStatus.BLOCKED : app.status} />
      </div>
      {policyApplied ? (
        <div className="mt-3 flex flex-wrap gap-1">
          {mdmActive ? (
            <Badge className="border border-emerald-200 bg-emerald-50 text-emerald-700">
              MDM enforced
            </Badge>
          ) : (
            <Badge className="border border-amber-200 bg-amber-50 text-amber-800">
              Requires MDM enrollment
            </Badge>
          )}
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

export function DeviceAppBoard({
  apps,
  deviceId,
  mdmActive,
  mdmMessage,
}: {
  apps: AppBoardItem[];
  deviceId: string;
  mdmActive: boolean;
  mdmMessage: string | null;
}) {
  const pendingApps = apps.filter(
    (app) => app.status === "REQUESTED" || app.status === "PENDING",
  );
  const allowedApps = apps.filter((app) => app.status === "ALLOWED");
  const blockedApps = apps.filter(
    (app) =>
      app.status === "BLOCKED" || app.status === "DENIED" || app.status === "UNSET",
  );

  return (
    <div className="space-y-6">
      <section>
        <div className="rounded-lg border border-white/70 bg-white/60 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-semibold text-slate-950">MDM app control</h2>
              <p className="mt-1 text-sm text-slate-600">
                App policy is scoped to this device and enforced with supervised-device
                MDM restrictions using bundle identifiers. DNS is not used for app
                enforcement.
              </p>
            </div>
            <Badge
              className={
                mdmActive
                  ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border border-amber-200 bg-amber-50 text-amber-800"
              }
            >
              {mdmActive ? "MDM active" : "Not enforceable yet"}
            </Badge>
          </div>
          {!mdmActive ? (
            <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              {mdmMessage ?? "Requires supervised MDM enrollment"}
            </p>
          ) : null}
        </div>
      </section>

      <section className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-950">Pending Requests</h2>
            <p className="text-sm text-slate-600">{pendingApps.length} apps</p>
          </div>
          {pendingApps.map((app) => (
            <AppCard key={app.id} app={app} mdmActive={mdmActive}>
              {app.requestReason ? (
                <p className="basis-full text-sm text-slate-600">{app.requestReason}</p>
              ) : null}
              {app.requestId ? (
                <>
                  <form action={approveRequestAction} className="flex gap-2">
                    <input type="hidden" name="requestId" value={app.requestId} />
                    <Input name="adminNote" placeholder="Admin note" className="h-9" />
                    <Button variant="success" size="sm" type="submit">
                      Approve app
                    </Button>
                  </form>
                  <form action={denyRequestAction} className="flex gap-2">
                    <input type="hidden" name="requestId" value={app.requestId} />
                    <Input name="adminNote" placeholder="Admin note" className="h-9" />
                    <Button variant="destructive" size="sm" type="submit">
                      Deny app
                    </Button>
                  </form>
                </>
              ) : (
                <>
                  <PolicyActionForm
                    app={app}
                    deviceId={deviceId}
                    status={PolicyStatus.ALLOWED}
                    variant="success"
                  />
                  <PolicyActionForm
                    app={app}
                    deviceId={deviceId}
                    status={PolicyStatus.BLOCKED}
                    variant="secondary"
                  />
                </>
              )}
            </AppCard>
          ))}
          {pendingApps.length === 0 ? (
            <p className="rounded-lg border border-white/70 bg-white/55 p-6 text-center text-sm text-slate-500">
              No pending app requests.
            </p>
          ) : null}
        </div>

        <div className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-950">Allowed Apps</h2>
            <p className="text-sm text-slate-600">{allowedApps.length} apps</p>
          </div>
          {allowedApps.map((app) => (
            <AppCard key={app.id} app={app} mdmActive={mdmActive}>
              <PolicyActionForm
                app={app}
                deviceId={deviceId}
                status={PolicyStatus.BLOCKED}
                variant="secondary"
              />
            </AppCard>
          ))}
          {allowedApps.length === 0 ? (
            <p className="rounded-lg border border-white/70 bg-white/55 p-6 text-center text-sm text-slate-500">
              No allowed apps.
            </p>
          ) : null}
        </div>

        <div className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-950">Blocked Apps</h2>
            <p className="text-sm text-slate-600">{blockedApps.length} apps</p>
          </div>
          {blockedApps.map((app) => (
            <AppCard key={app.id} app={app} mdmActive={mdmActive}>
              <PolicyActionForm
                app={app}
                deviceId={deviceId}
                status={PolicyStatus.ALLOWED}
                variant="success"
              />
            </AppCard>
          ))}
          {blockedApps.length === 0 ? (
            <p className="rounded-lg border border-white/70 bg-white/55 p-6 text-center text-sm text-slate-500">
              No blocked apps.
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
