import Link from "next/link";
import {
  AppWindow,
  BellDot,
  Globe,
  LogOut,
  MonitorSmartphone,
  ShieldCheck,
} from "lucide-react";
import { logoutAction } from "@/app/actions/auth";
import {
  completeUserDeviceSetup,
  requestAppByDeviceCode,
  requestWebsiteByDomain,
} from "@/app/actions/user";
import { AppIcon } from "@/components/app-icon";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/form";
import {
  BackgroundJobStatus,
  BackgroundJobType,
  PolicyStatus,
  RequestStatus,
  RequestType,
  Role,
  WebsitePolicyAction,
} from "@/generated/prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { getRequestableBlockedQueries } from "@/lib/dns/adguard-provider";
import {
  OPTIONAL_SETUP_CATEGORIES,
  REQUIRED_CATEGORY_KEYS,
  getFilterCategoryDefinition,
} from "@/lib/dns/filter-categories";
import { displayTarget } from "@/lib/policy";
import { prisma } from "@/lib/prisma";
import { cn, formatDate } from "@/lib/utils";

export const dynamic = "force-dynamic";

type UserView = "dashboard" | "request-website" | "request-app" | "requests";

function selectedView(value?: string): UserView {
  if (
    value === "request-website" ||
    value === "request-app" ||
    value === "requests"
  ) {
    return value;
  }

  return "dashboard";
}

function userPortalHref(deviceCode: string, view?: UserView) {
  const params = new URLSearchParams({ deviceCode });

  if (view && view !== "dashboard") {
    params.set("view", view);
  }

  return `/user?${params.toString()}`;
}

function setupProtectionStatus(job?: {
  error?: string | null;
  status: BackgroundJobStatus;
} | null) {
  if (!job) {
    return {
      className: "border-sky-200 bg-sky-50 text-sky-800",
      message: "Setup saved. Protection will apply shortly.",
      title: "Setup saved",
    };
  }

  if (
    job.status === BackgroundJobStatus.QUEUED ||
    job.status === BackgroundJobStatus.RUNNING
  ) {
    return {
      className: "border-amber-200 bg-amber-50 text-amber-800",
      message: "PhoneFilter is applying DNS protection in the background.",
      title: "Applying protection",
    };
  }

  if (job.status === BackgroundJobStatus.COMPLETE) {
    return {
      className: "border-emerald-200 bg-emerald-50 text-emerald-800",
      message: "Protection is active for this device.",
      title: "Protection active",
    };
  }

  return {
    className: "border-rose-200 bg-rose-50 text-rose-700",
    message: job.error ?? "Setup failed. An admin will review the sync job.",
    title: "Setup failed, admin will review",
  };
}

function appRequestLabel(status: PolicyStatus) {
  if (status === PolicyStatus.ALLOWED) {
    return "Request app restriction";
  }

  return "Request app approval";
}

function Shell({
  children,
  showLogout = false,
  userName,
}: {
  children: React.ReactNode;
  showLogout?: boolean;
  userName?: string | null;
}) {
  return (
    <div className="min-h-screen overflow-x-hidden px-3 py-3 sm:px-6">
      <header className="glass-shell sticky top-3 z-30 mx-auto flex max-w-3xl items-center justify-between gap-3 rounded-lg px-3 py-3">
        <Link href="/user" className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-950 text-white">
            <MonitorSmartphone className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-950">
              PhoneFilter
            </p>
            <p className="truncate text-xs text-slate-500">
              {userName ?? "Protected device"}
            </p>
          </div>
        </Link>

        {showLogout ? (
          <form action={logoutAction}>
            <Button variant="secondary" size="sm" type="submit">
              <LogOut className="h-4 w-4" aria-hidden="true" />
              Log out
            </Button>
          </form>
        ) : null}
      </header>

      <main className="mx-auto max-w-3xl pb-20 pt-5">{children}</main>
    </div>
  );
}

function DeviceNotFound({ userName }: { userName?: string | null }) {
  return (
    <Shell showLogout={Boolean(userName)} userName={userName}>
      <Card>
        <CardHeader>
          <CardTitle>Device not found</CardTitle>
          <CardDescription>
            Ask your admin to reinstall the profile.
          </CardDescription>
        </CardHeader>
      </Card>
    </Shell>
  );
}

function LoginSetupRequired({ userName }: { userName?: string | null }) {
  return (
    <Shell showLogout={Boolean(userName)} userName={userName}>
      <Card>
        <CardHeader>
          <CardTitle>Open PhoneFilter from your Web Clip</CardTitle>
          <CardDescription>
            The Web Clip identifies this device automatically. You can also log in
            with a prototype account.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/login" className={cn(buttonVariants(), "w-full")}>
            Log in
          </Link>
        </CardContent>
      </Card>
    </Shell>
  );
}

function SetupWizard({
  device,
  userName,
}: {
  device: {
    deviceCode: string;
    deviceName: string;
    owner: { displayName: string };
  };
  userName?: string | null;
}) {
  const requiredCategories = REQUIRED_CATEGORY_KEYS.map(getFilterCategoryDefinition);

  return (
    <Shell showLogout={Boolean(userName)} userName={userName ?? device.owner.displayName}>
      <form action={completeUserDeviceSetup} className="space-y-5">
        <input type="hidden" name="deviceCode" value={device.deviceCode} />

        <Card>
          <CardHeader>
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-lg bg-slate-950 text-white">
              <ShieldCheck className="h-6 w-6" aria-hidden="true" />
            </div>
            <CardTitle>Welcome to PhoneFilter</CardTitle>
            <CardDescription>
              This setup will help choose what should be blocked on this device.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="rounded-lg border border-white/60 bg-white/55 p-4">
              <p className="text-sm text-slate-600">Protected device</p>
              <p className="mt-1 text-lg font-semibold text-slate-950">
                {device.deviceName}
              </p>
              <p className="mt-1 text-sm text-slate-600">
                Owner: {device.owner.displayName}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Safety filters</CardTitle>
            <CardDescription>
              Choose optional categories. Required safety filters are always enabled.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              {OPTIONAL_SETUP_CATEGORIES.map((category) => (
                <label
                  key={category.key}
                  className="flex min-h-20 cursor-pointer items-center gap-3 rounded-lg border border-white/60 bg-white/55 p-4"
                >
                  <input
                    name="categoryKey"
                    type="checkbox"
                    value={category.key}
                    className="h-5 w-5 accent-slate-950"
                  />
                  <span className="min-w-0">
                    <span className="block text-base font-semibold text-slate-950">
                      {category.emoji} {category.name}
                    </span>
                    <span className="mt-1 block text-xs text-slate-500">
                      Optional filter
                    </span>
                  </span>
                </label>
              ))}
            </div>

            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4">
              <p className="text-sm font-semibold text-emerald-800">
                Always enabled
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {requiredCategories.map((category) => (
                  <Badge
                    key={category.key}
                    className="border border-emerald-200 bg-white/70 text-emerald-800"
                  >
                    {category.emoji} {category.name}
                  </Badge>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Websites</CardTitle>
            <CardDescription>One domain per line.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Textarea
              className="min-h-32"
              name="blockedWebsites"
              placeholder={"Block websites\nreddit.com\nexample.org"}
            />
            <Textarea
              className="min-h-32"
              name="allowedWebsites"
              placeholder={"Allow websites\nschool.edu\nexample.com"}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Apps</CardTitle>
            <CardDescription>
              App requests are handled through MDM policy. App enforcement requires
              supervised MDM.
            </CardDescription>
          </CardHeader>
        </Card>

        <Button className="min-h-12 w-full text-base" type="submit">
          Finish setup
        </Button>
      </form>
    </Shell>
  );
}

export default async function UserPortalPage({
  searchParams,
}: {
  searchParams?: Promise<{
    deviceCode?: string;
    deviceId?: string;
    setup?: string;
    setupError?: string;
    view?: string;
  }>;
}) {
  const params = await searchParams;
  const currentUser = await getCurrentUser();
  const userName = currentUser?.displayName ?? null;

  if (params?.setupError === "device-not-found") {
    return <DeviceNotFound userName={userName} />;
  }

  const deviceByCode = params?.deviceCode
    ? await prisma.device.findUnique({
        where: { deviceCode: params.deviceCode },
        include: {
          appPolicies: {
            include: { app: true },
            orderBy: { app: { name: "asc" } },
          },
          backgroundJobs: {
            orderBy: { updatedAt: "desc" },
            take: 1,
            where: {
              type: {
                in: [
                  BackgroundJobType.DNS_CONFIG_SYNC,
                  BackgroundJobType.USER_SETUP_SYNC,
                ],
              },
            },
          },
          categoryPolicies: {
            include: { category: true },
            orderBy: { category: { name: "asc" } },
          },
          owner: true,
          requests: {
            include: {
              app: true,
              decidedBy: true,
              website: true,
            },
            orderBy: { createdAt: "desc" },
          },
          websitePolicyRules: {
            orderBy: [{ action: "asc" }, { domain: "asc" }],
          },
        },
      })
    : null;

  if (
    params?.deviceCode &&
    (!deviceByCode ||
      deviceByCode.status === "ARCHIVED" ||
      (currentUser?.role === Role.USER &&
        currentUser.id !== deviceByCode.ownerUserId))
  ) {
    return <DeviceNotFound userName={userName} />;
  }

  const fallbackDevices =
    !deviceByCode && currentUser?.role === Role.USER
      ? await prisma.device.findMany({
          where: {
            ownerUserId: currentUser.id,
            status: { not: "ARCHIVED" },
          },
          include: {
            appPolicies: {
              include: { app: true },
              orderBy: { app: { name: "asc" } },
            },
            backgroundJobs: {
              orderBy: { updatedAt: "desc" },
              take: 1,
              where: {
                type: {
                  in: [
                    BackgroundJobType.DNS_CONFIG_SYNC,
                    BackgroundJobType.USER_SETUP_SYNC,
                  ],
                },
              },
            },
            categoryPolicies: {
              include: { category: true },
              orderBy: { category: { name: "asc" } },
            },
            owner: true,
            requests: {
              include: {
                app: true,
                decidedBy: true,
                website: true,
              },
              orderBy: { createdAt: "desc" },
            },
            websitePolicyRules: {
              orderBy: [{ action: "asc" }, { domain: "asc" }],
            },
          },
          orderBy: { deviceName: "asc" },
        })
      : [];
  const device =
    deviceByCode ??
    fallbackDevices.find((item) => item.id === params?.deviceId) ??
    fallbackDevices[0] ??
    null;

  if (!device) {
    return <LoginSetupRequired userName={userName} />;
  }

  if (!device.userSetupCompleted) {
    return (
      <SetupWizard
        device={device}
        userName={userName ?? device.owner.displayName}
      />
    );
  }

  const activeView = selectedView(params?.view);
  const baseDeviceCode = device.deviceCode;
  const enabledCategories = device.categoryPolicies.filter((policy) => policy.enabled);
  const blockedRules = device.websitePolicyRules.filter(
    (rule) => rule.action === WebsitePolicyAction.BLOCK,
  );
  const allowedRules = device.websitePolicyRules.filter(
    (rule) => rule.action === WebsitePolicyAction.ALLOW,
  );
  const pendingRequests = device.requests.filter(
    (request) => request.status === RequestStatus.PENDING,
  );
  const requestableApps = device.appPolicies.filter(
    (policy) =>
      policy.status === PolicyStatus.ALLOWED ||
      policy.status === PolicyStatus.BLOCKED ||
      policy.status === PolicyStatus.DENIED,
  );
  const latestSetupJob = device.backgroundJobs[0] ?? null;
  const protectionStatus = setupProtectionStatus(latestSetupJob);
  const recentBlockedWebsites = await getRequestableBlockedQueries(device.id).catch(
    () => [],
  );

  return (
    <Shell showLogout={Boolean(userName)} userName={userName ?? device.owner.displayName}>
      <div className="space-y-5">
        {params?.setup === "complete" ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            Setup saved. PhoneFilter is applying protection in the background.
          </div>
        ) : null}

        <div
          className={cn(
            "rounded-lg border px-4 py-3 text-sm",
            protectionStatus.className,
          )}
        >
          <p className="font-semibold">{protectionStatus.title}</p>
          <p className="mt-1">{protectionStatus.message}</p>
        </div>

        <Card>
          <CardHeader>
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-lg bg-slate-950 text-white">
              <MonitorSmartphone className="h-6 w-6" aria-hidden="true" />
            </div>
            <CardTitle>{device.deviceName}</CardTitle>
            <CardDescription>
              Protected for {device.owner.displayName}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                <p className="text-xs font-semibold uppercase text-slate-500">
                  Categories
                </p>
                <p className="mt-1 text-xl font-semibold text-slate-950">
                  {enabledCategories.length}
                </p>
              </div>
              <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                <p className="text-xs font-semibold uppercase text-slate-500">
                  Blocked
                </p>
                <p className="mt-1 text-xl font-semibold text-slate-950">
                  {blockedRules.length}
                </p>
              </div>
              <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                <p className="text-xs font-semibold uppercase text-slate-500">
                  Pending
                </p>
                <p className="mt-1 text-xl font-semibold text-slate-950">
                  {pendingRequests.length}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <nav className="glass-shell grid grid-cols-3 gap-2 rounded-lg p-2 sm:flex sm:flex-wrap">
          <Link
            href={userPortalHref(baseDeviceCode, "request-website")}
            className={cn(
              buttonVariants({
                variant: activeView === "request-website" ? "default" : "secondary",
              }),
              "min-h-12",
            )}
          >
            <Globe className="h-4 w-4" aria-hidden="true" />
            Website
          </Link>
          <Link
            href={userPortalHref(baseDeviceCode, "request-app")}
            className={cn(
              buttonVariants({
                variant: activeView === "request-app" ? "default" : "secondary",
              }),
              "min-h-12",
            )}
          >
            <AppWindow className="h-4 w-4" aria-hidden="true" />
            App
          </Link>
          <Link
            href={userPortalHref(baseDeviceCode, "requests")}
            className={cn(
              buttonVariants({
                variant: activeView === "requests" ? "default" : "secondary",
              }),
              "min-h-12",
            )}
          >
            <BellDot className="h-4 w-4" aria-hidden="true" />
            Status
          </Link>
        </nav>

        {activeView === "dashboard" ? (
          <div className="space-y-5">
            <Card>
              <CardHeader>
                <CardTitle>Active filters</CardTitle>
                <CardDescription>Device-level category filtering.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap gap-2">
                  {enabledCategories.map((policy) => (
                    <Badge
                      key={policy.id}
                      className="border border-emerald-200 bg-emerald-50 text-emerald-800"
                    >
                      {policy.category.name}
                    </Badge>
                  ))}
                  {enabledCategories.length === 0 ? (
                    <p className="text-sm text-slate-500">
                      No category filters are enabled yet.
                    </p>
                  ) : null}
                </div>
              </CardContent>
            </Card>

            <section className="grid gap-4 md:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Blocked websites</CardTitle>
                  <CardDescription>Permanent deny rules.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {blockedRules.slice(0, 8).map((rule) => (
                    <div
                      key={rule.id}
                      className="rounded-lg border border-white/60 bg-white/55 px-3 py-2 text-sm font-medium text-slate-900"
                    >
                      {rule.domain}
                    </div>
                  ))}
                  {blockedRules.length === 0 ? (
                    <p className="text-sm text-slate-500">No blocked websites.</p>
                  ) : null}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Allowed websites</CardTitle>
                  <CardDescription>Permanent allow rules.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {allowedRules.slice(0, 8).map((rule) => (
                    <div
                      key={rule.id}
                      className="rounded-lg border border-white/60 bg-white/55 px-3 py-2 text-sm font-medium text-slate-900"
                    >
                      {rule.domain}
                    </div>
                  ))}
                  {allowedRules.length === 0 ? (
                    <p className="text-sm text-slate-500">No allowed websites.</p>
                  ) : null}
                </CardContent>
              </Card>
            </section>

            <Card>
              <CardHeader>
                <CardTitle>Recently blocked</CardTitle>
                <CardDescription>Request access to real websites.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {recentBlockedWebsites.slice(0, 6).map((query) => (
                  <form
                    key={query.id}
                    action={requestWebsiteByDomain}
                    className="rounded-lg border border-white/60 bg-white/55 p-3"
                  >
                    <input type="hidden" name="deviceCode" value={baseDeviceCode} />
                    <input type="hidden" name="domain" value={query.domain} />
                    <input
                      type="hidden"
                      name="reason"
                      value="Requested from recently blocked website."
                    />
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="break-all font-medium text-slate-950">
                          {query.domain}
                        </p>
                        <p className="text-xs text-slate-500">
                          {query.blockReason} · {formatDate(query.timestamp)}
                        </p>
                      </div>
                      <Button variant="secondary" type="submit">
                        Request
                      </Button>
                    </div>
                  </form>
                ))}
                {recentBlockedWebsites.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    No requestable blocked websites yet.
                  </p>
                ) : null}
              </CardContent>
            </Card>
          </div>
        ) : null}

        {activeView === "request-website" ? (
          <Card>
            <CardHeader>
              <CardTitle>Request Website</CardTitle>
              <CardDescription>
                Permanent access request for this device.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form action={requestWebsiteByDomain} className="space-y-4">
                <input type="hidden" name="deviceCode" value={baseDeviceCode} />
                <Input
                  name="domain"
                  placeholder="reddit.com"
                  inputMode="url"
                  required
                />
                <Textarea
                  name="reason"
                  placeholder="Why should this website be allowed?"
                  required
                />
                <Button className="min-h-12 w-full" type="submit">
                  Send request
                </Button>
              </form>
            </CardContent>
          </Card>
        ) : null}

        {activeView === "request-app" ? (
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Request App</CardTitle>
                <CardDescription>
                  Apps are handled through MDM. App enforcement requires supervised MDM.
                </CardDescription>
              </CardHeader>
            </Card>
            {requestableApps.map((policy) => (
              <Card key={policy.id}>
                <CardContent className="space-y-4">
                  <div className="flex items-start gap-3">
                    <AppIcon name={policy.app.name} iconUrl={policy.app.iconUrl} />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-slate-950">
                        {policy.app.name}
                      </p>
                      <p className="text-sm text-slate-500">
                        {policy.app.category}
                      </p>
                    </div>
                    <StatusBadge status={policy.status} />
                  </div>
                  <form action={requestAppByDeviceCode} className="space-y-3">
                    <input type="hidden" name="deviceCode" value={baseDeviceCode} />
                    <input type="hidden" name="appId" value={policy.appId} />
                    <Textarea
                      name="reason"
                      placeholder={`Why do you need ${policy.app.name}?`}
                      required
                    />
                    <Button className="min-h-12 w-full" variant="secondary" type="submit">
                      {appRequestLabel(policy.status)}
                    </Button>
                  </form>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : null}

        {activeView === "requests" ? (
          <Card>
            <CardHeader>
              <CardTitle>Request Status</CardTitle>
              <CardDescription>
                Permanent approval requests for this device.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {device.requests.map((request) => (
                <div
                  key={request.id}
                  className="rounded-lg border border-white/60 bg-white/55 p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-all font-semibold text-slate-950">
                        {displayTarget(request)}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {request.type === RequestType.APP_REQUEST ? "App" : "Website"} ·{" "}
                        {formatDate(request.createdAt)}
                      </p>
                    </div>
                    <StatusBadge status={request.status} />
                  </div>
                  <p className="mt-3 text-sm text-slate-600">{request.reason}</p>
                  {request.adminNote ? (
                    <p className="mt-3 rounded-md bg-white/70 px-3 py-2 text-sm text-slate-600">
                      {request.adminNote}
                    </p>
                  ) : null}
                </div>
              ))}
              {device.requests.length === 0 ? (
                <p className="text-sm text-slate-500">No requests yet.</p>
              ) : null}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </Shell>
  );
}
