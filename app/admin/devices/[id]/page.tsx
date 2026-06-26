import Link from "next/link";
import {
  AppWindow,
  ArrowLeft,
  Blocks,
  Download,
  FileCog,
  FileSearch,
  Globe,
  LayoutDashboard,
  ListFilter,
  RefreshCw,
  Settings,
  ShieldCheck,
  Trash2,
  Wifi,
} from "lucide-react";
import {
  addDeviceWebsiteDomainsAction,
  checkMdmEnrollmentAction,
  createManualDnsProfileAction,
  createDeviceWebsitePolicyRuleAction,
  createWebsiteRequestFromLogAction,
  createOrUpdateAdGuardClientForDeviceAction,
  decodeLatestDnsProfilePayloadAction,
  deleteAdGuardClientAction,
  deleteWebsitePolicyRuleAction,
  disableDeviceCategoryAction,
  enableDeviceCategoryAction,
  importBlockyLogsAction,
  pushDnsProfileAction,
  rebuildSyncBlockyConfigAction,
  refreshDnsProfileCommandStatusAction,
  saveAdGuardClientLinkAction,
  testBlockyResolutionAction,
  updateWebsitePolicyRuleAction,
  updateDeviceSettingsAction,
} from "@/app/actions/admin";
import { DeviceAppBoard } from "@/components/admin/device-app-board";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/form";
import { Table, Td, Th } from "@/components/ui/table";
import {
  CategoryEnforcementMode,
  DeviceStatus,
  DeviceProfileType,
  PolicyStatus,
  RequestStatus,
  RequestType,
  Role,
  WebsitePolicyAction,
} from "@/generated/prisma/client";
import {
  getClients,
  getDeviceDnsActivity,
} from "@/lib/dns/adguard-provider";
import { dnsClientId, dnsProviderDisplayName } from "@/lib/dns/provider";
import {
  candidateMatchesDevice,
  isDerivedSetupComplete,
  payloadStatusLabel,
  setupStatusLabel,
} from "@/lib/device-setup-status";
import {
  ensureFilterCategoryDefinitions,
  FILTER_CATEGORIES,
} from "@/lib/dns/filter-categories";
import { getBlockyDeviceHealth } from "@/lib/dns/blocky-provider";
import { mdmDeviceCapability } from "@/lib/mdm/apple-mdm-provider";
import { listEnrolledDevices } from "@/lib/mdm/micromdm-provider";
import {
  decodeBase64Utf8,
  deviceScopedDohUrl,
  managedDnsServerUrlFromProfileXml,
} from "@/lib/mdm/profiles";
import { testConnection as testMdmConnection } from "@/lib/mdm/provider";
import { defaultToPolicyStatus } from "@/lib/policy";
import { prisma } from "@/lib/prisma";
import { cn, formatDate } from "@/lib/utils";

const deviceTabs = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "apps", label: "Apps", icon: AppWindow },
  { id: "websites", label: "Websites", icon: Globe },
  { id: "categories", label: "Categories", icon: Blocks },
  { id: "logs", label: "DNS Logs", icon: Wifi },
  { id: "profile", label: "Enrollment", icon: FileCog },
  { id: "settings", label: "Settings", icon: Settings },
] as const;

type DeviceTab = (typeof deviceTabs)[number]["id"];

function activeDeviceTab(tab?: string): DeviceTab {
  if (tab === "dns") {
    return "logs";
  }

  return deviceTabs.some((item) => item.id === tab)
    ? (tab as DeviceTab)
    : "overview";
}

function countStatus<T extends { status: PolicyStatus }>(
  rows: T[],
  status: T["status"],
) {
  return rows.filter((row) => row.status === status).length;
}

function dnsBadgeClass(status: "ALLOWED" | "BLOCKED") {
  return status === "BLOCKED"
    ? "border border-rose-200 bg-rose-50 text-rose-700"
    : "border border-emerald-200 bg-emerald-50 text-emerald-700";
}

export default async function AdminDeviceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{
    blocky?: string;
    blockyDoh?: string;
    blockyLogs?: string;
    blockyRestart?: string;
    blockySync?: string;
    blockyTest?: string;
    blockyValidate?: string;
    dnsProfile?: string;
    enrollment?: string;
    message?: string;
    profile?: string;
    profileError?: string;
    serverUrl?: string;
    setup?: string;
    tab?: string;
    technical?: string;
  }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const activeTab = activeDeviceTab(query?.tab);
  const includeTechnical = query?.technical === "1";

  await ensureFilterCategoryDefinitions();

  const [
    device,
    apps,
    users,
    categories,
    clientsResult,
    dnsLogs,
    mdmConnection,
    mdmEnrollmentCandidates,
    latestBlockyDiagnostic,
    blockyHealth,
  ] = await Promise.all([
    prisma.device.findUniqueOrThrow({
      where: { id },
      include: {
        owner: true,
        categoryPolicies: {
          include: { category: true },
          orderBy: { updatedAt: "desc" },
        },
        dnsPolicyChanges: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
        profiles: {
          orderBy: { createdAt: "desc" },
          take: 5,
        },
        mdmCommands: {
          orderBy: { createdAt: "desc" },
          take: 10,
        },
        appPolicies: {
          include: {
            app: { include: { domainMappings: true } },
            updatedBy: true,
          },
          orderBy: { app: { name: "asc" } },
        },
        websitePolicies: {
          include: { website: true, updatedBy: true },
          orderBy: { website: { domain: "asc" } },
        },
        websitePolicyRules: {
          include: { createdBy: true },
          orderBy: [{ action: "asc" }, { domain: "asc" }],
        },
        requests: {
          include: {
            app: true,
            decidedBy: true,
            user: true,
            website: true,
          },
          orderBy: { createdAt: "desc" },
        },
        policyChanges: {
          orderBy: { createdAt: "desc" },
          take: 10,
        },
      },
    }),
    prisma.app.findMany({
      include: { domainMappings: true },
      orderBy: { name: "asc" },
    }),
    prisma.user.findMany({
      where: { role: Role.USER, isActive: true },
      orderBy: { displayName: "asc" },
    }),
    prisma.filterCategory.findMany({
      include: {
        devicePolicies: {
          where: { deviceId: id },
          take: 1,
        },
      },
      orderBy: { name: "asc" },
    }),
    getClients()
      .then((result) => ({ ...result, error: null as string | null }))
      .catch((error) => ({
        autoClients: [],
        clients: [],
        configured: false,
        error: error instanceof Error ? error.message : String(error),
        supportedTags: [],
      })),
    getDeviceDnsActivity(id, { includeTechnical }).catch(() => []),
    testMdmConnection().catch((error) => ({
      checkedAt: new Date().toISOString(),
      configured: false,
      connected: false,
      message: error instanceof Error ? error.message : String(error),
      provider: process.env.MDM_PROVIDER?.trim() || "micromdm",
    })),
    listEnrolledDevices().catch((error) => ({
      configured: false,
      devices: [],
      message: error instanceof Error ? error.message : String(error),
    })),
    prisma.auditLog.findFirst({
      where: {
        action: "ADMIN_TEST_BLOCKY_RESOLUTION",
        targetId: id,
        targetType: "DEVICE",
      },
      orderBy: { createdAt: "desc" },
    }),
    getBlockyDeviceHealth(id).catch(() => null),
  ]);

  const appPolicyById = new Map(
    device.appPolicies.map((policy) => [policy.appId, policy]),
  );
  const appRows = apps.map((app) => {
    const policy = appPolicyById.get(app.id);
    const request = device.requests.find(
      (item) =>
        item.appId === app.id &&
        item.type === RequestType.APP_REQUEST &&
        item.status === RequestStatus.PENDING,
    );
    return {
      app,
      policy,
      request,
      domainCount: app.domainMappings.length,
      status: policy?.status ?? defaultToPolicyStatus(app.defaultPolicy),
      updatedAt: policy?.updatedAt,
      updatedBy: policy?.updatedBy,
    };
  });
  const appLibrary = appRows.map((row) => ({
    appStoreId: row.app.appStoreId,
    bundleId: row.app.bundleId,
    category: row.app.category,
    domainCount: row.domainCount,
    iconUrl: row.app.iconUrl,
    id: row.app.id,
    name: row.app.name,
    requestId: row.request?.id ?? null,
    requestReason: row.request?.reason ?? null,
    status: row.status,
  }));
  const mdmCapability = mdmDeviceCapability(device);
  const pendingRequests = device.requests.filter(
    (request) => request.status === RequestStatus.PENDING,
  );
  const latestEnrollmentProfile =
    device.profiles.find(
      (profile) => profile.profileType === DeviceProfileType.MDM_ENROLLMENT,
    ) ?? null;
  const latestHelperProfile =
    device.profiles.find(
      (profile) => profile.profileType === DeviceProfileType.DNS_WEBCLIP_HELPER,
    ) ?? null;
  const latestProfile = latestEnrollmentProfile ?? latestHelperProfile;
  const latestMdmCommand = device.mdmCommands[0];
  const generatedClientName = dnsClientId(device.deviceCode);
  const dnsProvider = dnsProviderDisplayName();
  const deviceDohUrl = (() => {
    try {
      return deviceScopedDohUrl(device.deviceCode);
    } catch {
      return null;
    }
  })();
  const blockyReady = Boolean(blockyHealth?.ready);
  const blockyHostname = blockyHealth?.hostname ?? device.blockyInstanceHostname ??
    (deviceDohUrl ? new URL(deviceDohUrl).hostname : null);
  const blockyHttpPort = blockyHealth?.port ?? device.blockyInstancePort ?? null;
  const blockyDnsTestPort = blockyHealth?.diagnosticDnsPort ??
    (blockyHttpPort ? blockyHttpPort + 10000 : null);
  const blockyConfigPath = blockyHealth?.configPath ?? device.blockyInstanceConfigPath ?? null;
  const blockyLogPath = blockyHealth?.logPath ?? device.blockyInstanceLogPath ?? null;
  const latestDnsProfileCommand = device.mdmCommands.find(
    (command) => command.commandType === "PUSH_DNS_PROFILE",
  );
  const latestDnsProfilePayload =
    latestDnsProfileCommand?.payload &&
    typeof latestDnsProfileCommand.payload === "object" &&
    !Array.isArray(latestDnsProfileCommand.payload)
      ? latestDnsProfileCommand.payload as Record<string, unknown>
      : null;
  const latestDnsProfileServerUrl =
    typeof latestDnsProfilePayload?.serverUrl === "string"
      ? latestDnsProfilePayload.serverUrl
      : null;
  const latestDnsProfileXmlHash =
    typeof latestDnsProfilePayload?.profileXmlSha256 === "string"
      ? latestDnsProfilePayload.profileXmlSha256
      : null;
  const latestDnsProfileXml =
    typeof latestDnsProfilePayload?.profileXml === "string"
      ? latestDnsProfilePayload.profileXml
      : typeof latestDnsProfilePayload?.profileBase64 === "string"
        ? (() => {
            try {
              return decodeBase64Utf8(latestDnsProfilePayload.profileBase64);
            } catch {
              return null;
            }
          })()
        : null;
  const latestDnsProfileDecodedServerUrl = latestDnsProfileXml
    ? managedDnsServerUrlFromProfileXml(latestDnsProfileXml)
    : null;
  const latestDnsCommandResponse =
    latestDnsProfileCommand?.response &&
    typeof latestDnsProfileCommand.response === "object" &&
    !Array.isArray(latestDnsProfileCommand.response)
      ? latestDnsProfileCommand.response as Record<string, unknown>
      : null;
  const latestDnsDeliveryDiagnostics =
    latestDnsCommandResponse?.deliveryDiagnostics &&
    typeof latestDnsCommandResponse.deliveryDiagnostics === "object" &&
    !Array.isArray(latestDnsCommandResponse.deliveryDiagnostics)
      ? latestDnsCommandResponse.deliveryDiagnostics as Record<string, unknown>
      : null;
  const latestDnsWebhook =
    latestDnsCommandResponse?.webhook &&
    typeof latestDnsCommandResponse.webhook === "object" &&
    !Array.isArray(latestDnsCommandResponse.webhook)
      ? latestDnsCommandResponse.webhook as Record<string, unknown>
      : null;
  const latestDnsCommandError =
    latestDnsProfileCommand?.error ??
    (typeof latestDnsWebhook?.status === "string" &&
    latestDnsWebhook.status !== "Acknowledged"
      ? `Device returned ${latestDnsWebhook.status}`
      : null);
  const legacyProviderClientReady =
    device.adguardClientName === generatedClientName &&
    device.adguardClientId === device.deviceCode;
  const providerClientReady = dnsProvider === "Blocky"
    ? blockyReady
    : legacyProviderClientReady;
  const managedDnsPayloadReady =
    providerClientReady && device.dnsPayloadStatus === "INSTALLED";
  const dnsTrafficObserved = dnsLogs.some((entry) => entry.source === "blocky");
  const blockyDiagnostic = latestBlockyDiagnostic?.metadata as
    | Record<string, unknown>
    | null
    | undefined;
  const derivedSetupComplete = isDerivedSetupComplete(device, {
    dnsTrafficObserved,
    providerClientReady,
  });
  const setupDisplay = setupStatusLabel(device, {
    dnsTrafficObserved,
    providerClientReady,
  });
  const dnsPayloadDisplay = payloadStatusLabel(device.dnsPayloadStatus);
  const webClipPayloadDisplay = payloadStatusLabel(device.webClipPayloadStatus);
  const mdmDisplay = device.mdmEnrolled ? "Enrolled" : "Not enrolled";
  const storedEnrollmentIdentity = Boolean(device.mdmUdid || device.udid);
  const canManualLinkEnrollment =
    !derivedSetupComplete && (!device.mdmEnrolled || !storedEnrollmentIdentity);
  const visibleEnrollmentCandidates = mdmEnrollmentCandidates.devices
    .filter((candidate) =>
      device.mdmEnrolled || derivedSetupComplete
        ? candidateMatchesDevice(device, candidate)
        : true,
    )
    .slice(0, 8);
  const categoryPolicyByKey = new Map(
    device.categoryPolicies.map((policy) => [policy.category.key, policy]),
  );
  const orderedCategories = FILTER_CATEGORIES.map((definition) => {
    const category =
      categories.find((item) => item.key === definition.key) ?? null;
    const policy =
      category?.devicePolicies[0] ??
      categoryPolicyByKey.get(definition.key) ??
      null;
    return {
      ...definition,
      category,
      cachedDomainCount: category?.cachedDomainCount ?? 0,
      enabled: Boolean(policy?.enabled),
      enforcementMode:
        policy?.enforcementMode ?? CategoryEnforcementMode.PER_CLIENT_RULES,
      policy,
      syncedToAdGuard: Boolean(policy?.syncedToAdGuard),
      syncMessage: policy?.syncMessage ?? null,
      sourceLabel: definition.appNames?.length
        ? "App Domain Map"
        : "Cached Blocklist Sources",
      sourceItems: definition.appNames?.length
        ? definition.appNames
        : definition.sources,
    };
  });

  return (
    <div className="space-y-6">
      <section className="glass-shell rounded-lg p-5">
        <Link
          href="/admin/devices"
          className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "mb-4")}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Devices
        </Link>

        <div className="flex flex-col gap-5 xl:flex-row xl:items-end xl:justify-between">
          <div>
            <p className="text-sm font-medium text-slate-600">
              Device management
            </p>
            <h1 className="mt-1 text-3xl font-semibold text-slate-950">
              {device.deviceName}
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              {device.deviceCode} · {device.owner.displayName}
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:min-w-[720px]">
            <div className="rounded-lg border border-white/60 bg-white/55 p-3">
              <p className="text-xs font-semibold uppercase text-slate-500">
                Setup
              </p>
              <p className="mt-1 break-all font-semibold text-slate-950">
                {setupDisplay}
              </p>
            </div>
            <div className="rounded-lg border border-white/60 bg-white/55 p-3">
              <p className="text-xs font-semibold uppercase text-slate-500">
                DNS Provider
              </p>
              <p className="mt-1 font-semibold text-slate-950">
                {providerClientReady ? "Ready" : "Pending"}
              </p>
              <p className="mt-1 break-all text-xs text-slate-500">
                {dnsProvider} ·{" "}
                {providerClientReady
                  ? blockyHostname
                  : "hostname instance pending"}
              </p>
            </div>
            <div className="rounded-lg border border-white/60 bg-white/55 p-3">
              <p className="text-xs font-semibold uppercase text-slate-500">
                Enrollment
              </p>
              <p className="mt-1 font-semibold text-slate-950">
                {mdmDisplay}
              </p>
              <p className="mt-1 break-all text-xs text-slate-500">
                {device.mdmUdid ?? device.udid ?? "Waiting for UDID"}
              </p>
            </div>
            <div className="rounded-lg border border-white/60 bg-white/55 p-3">
              <p className="text-xs font-semibold uppercase text-slate-500">
                Owner
              </p>
              <p className="mt-1 truncate font-semibold text-slate-950">
                {device.owner.displayName}
              </p>
            </div>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          <Link
            href="/admin/devices"
            className={cn(buttonVariants({ variant: "secondary" }))}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back
          </Link>
          <Link
            href={`/admin/devices/${device.id}?tab=logs`}
            className={cn(buttonVariants({ variant: "secondary" }))}
          >
            <Wifi className="h-4 w-4" aria-hidden="true" />
            View Logs
          </Link>
          <Link
            href={`/admin/devices/${device.id}?tab=settings`}
            className={cn(buttonVariants({ variant: "secondary" }))}
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
            Settings
          </Link>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {[
          {
            count: `${appLibrary.length} apps`,
            href: "apps",
            icon: AppWindow,
            label: "Apps",
            text: "Approve or block apps through MDM policy.",
          },
          {
            count: `${device.websitePolicyRules.length} rules`,
            href: "websites",
            icon: Globe,
            label: "Websites",
            text: "Manage device allow and deny lists.",
          },
          {
            count: `${orderedCategories.filter((category) => category.enabled).length} enabled`,
            href: "categories",
            icon: Blocks,
            label: "Categories",
            text: "One-click blocklist categories.",
          },
          {
            count: `${dnsLogs.length} rows`,
            href: "logs",
            icon: Wifi,
            label: "DNS Logs",
            text: "Useful browsing activity only.",
          },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <Link
              key={card.href}
              href={`/admin/devices/${device.id}?tab=${card.href}`}
              className={cn(
                "glass-shell rounded-lg p-5 transition hover:-translate-y-0.5 hover:bg-white/70",
                activeTab === card.href ? "ring-2 ring-slate-950/80" : "",
              )}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xl font-semibold text-slate-950">
                    {card.label}
                  </p>
                  <p className="mt-2 text-sm text-slate-600">{card.text}</p>
                </div>
                <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-slate-950 text-white">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </div>
              </div>
              <Badge className="mt-4 border border-white/70 bg-white/70 text-slate-700">
                {card.count}
              </Badge>
            </Link>
          );
        })}
      </section>

      <nav className="glass-shell flex gap-1 overflow-x-auto rounded-lg p-2">
        {deviceTabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <Link
              key={tab.id}
              href={`/admin/devices/${device.id}?tab=${tab.id}`}
              className={cn(
                buttonVariants({
                  variant: activeTab === tab.id ? "default" : "ghost",
                  size: "sm",
                }),
                "shrink-0",
              )}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {tab.label}
            </Link>
          );
        })}
      </nav>

      {activeTab === "overview" ? (
        <div className="space-y-6">
          <section className="grid gap-4 md:grid-cols-3">
            <Card>
              <p className="text-sm text-slate-600">Owner</p>
              <p className="mt-2 font-semibold text-slate-950">
                {device.owner.displayName}
              </p>
              <p className="text-xs text-slate-500">{device.owner.email}</p>
            </Card>
            <Card>
              <p className="text-sm text-slate-600">Device Code</p>
              <p className="mt-2 font-semibold text-slate-950">
                {device.deviceCode}
              </p>
              <p className="text-xs text-slate-500">Stable PhoneFilter identifier.</p>
            </Card>
            <Card>
              <p className="text-sm text-slate-600">DNS identity</p>
              <p className="mt-2 font-semibold text-slate-950">
                {generatedClientName}
              </p>
              <p className="text-xs text-slate-500">
                {blockyHostname ?? "No hostname assigned yet"}
              </p>
            </Card>
          </section>

          <section className="grid gap-4 md:grid-cols-5">
            <Card>
              <p className="text-sm text-slate-600">DNS web filtering</p>
              <Badge
                className={
                  providerClientReady
                    ? "mt-2 border border-violet-200 bg-violet-50 text-violet-700"
                    : "mt-2 border border-amber-200 bg-amber-50 text-amber-800"
                }
              >
                {providerClientReady ? "Host routed" : "Instance pending"}
              </Badge>
            </Card>
            <Card>
              <p className="text-sm text-slate-600">MDM app control</p>
              <Badge
                className={
                  mdmConnection.connected && mdmCapability.active
                    ? "mt-2 border border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "mt-2 border border-amber-200 bg-amber-50 text-amber-800"
                }
              >
                {mdmConnection.connected && mdmCapability.active
                  ? "MDM enforced"
                  : mdmConnection.configured
                    ? "MDM pending"
                    : "Not configured"}
              </Badge>
              <p className="mt-2 text-xs text-slate-500">
                {mdmDisplay} · {mdmCapability.reason ?? mdmConnection.message}
              </p>
            </Card>
            <Card>
              <p className="text-sm text-slate-600">Profile</p>
              <Badge
                className={
                  latestProfile
                    ? "mt-2 border border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "mt-2 border border-slate-200 bg-white/70 text-slate-700"
                }
              >
                {latestProfile ? "Generated" : "Not generated"}
              </Badge>
            </Card>
            <Card>
              <p className="text-sm text-slate-600">Apps</p>
              <p className="mt-2 font-semibold text-slate-950">
                {countStatus(appRows, PolicyStatus.ALLOWED)} allowed ·{" "}
                {countStatus(appRows, PolicyStatus.BLOCKED)} blocked
              </p>
            </Card>
            <Card>
              <p className="text-sm text-slate-600">Requests</p>
              <p className="mt-2 font-semibold text-slate-950">
                {pendingRequests.length} pending
              </p>
            </Card>
          </section>

          <Card>
            <CardHeader>
              <CardTitle>DNS filtering</CardTitle>
              <CardDescription>
                PhoneFilter enforces website and category policy through {dnsProvider}.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3 md:grid-cols-3">
                <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                  <p className="font-semibold text-slate-950">Apple profiles</p>
                  <p className="mt-1 text-sm text-slate-600">
                    Admin installs the MDM enrollment profile first. MicroMDM pushes
                    DNS and Web Clip profiles after enrollment.
                  </p>
                </div>
                <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                  <p className="font-semibold text-slate-950">Device rules</p>
                  <p className="mt-1 text-sm text-slate-600">
                    Website and category decisions update this device and queue DNS
                    provider sync immediately.
                  </p>
                </div>
                <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                  <p className="font-semibold text-slate-950">Device client active</p>
                  <p className="mt-1 text-sm text-slate-600">
                    Website and category rules are written into the DNS provider config.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Recent device changes</CardTitle>
              <CardDescription>Latest DNS policy records.</CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <thead>
                  <tr>
                    <Th>Target</Th>
                    <Th>Action</Th>
                    <Th>Status</Th>
                    <Th>Created</Th>
                  </tr>
                </thead>
                <tbody>
                  {device.policyChanges.map((change) => (
                    <tr key={change.id}>
                      <Td className="font-medium text-slate-950">
                        {change.targetType}
                      </Td>
                      <Td>{change.action}</Td>
                      <Td>{change.status}</Td>
                      <Td>{formatDate(change.createdAt)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              {device.policyChanges.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">
                  No policy changes have been recorded for this device.
                </p>
              ) : null}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {activeTab === "apps" ? (
        <DeviceAppBoard
          apps={appLibrary}
          deviceId={device.id}
          mdmActive={mdmCapability.active}
          mdmMessage={mdmCapability.reason}
        />
      ) : null}

      {activeTab === "websites" ? (
        <div className="space-y-6">
          <section className="grid gap-6 xl:grid-cols-[420px_1fr]">
            <Card>
              <CardHeader>
                <CardTitle>Domain editor</CardTitle>
                <CardDescription>
                  One domain per line. Rules are scoped to this device.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form action={addDeviceWebsiteDomainsAction} className="space-y-4">
                  <input type="hidden" name="deviceId" value={device.id} />
                  <Textarea
                    name="domains"
                    placeholder={"reddit.com\nyoutube.com\nexample.org"}
                    required
                    className="min-h-48"
                  />
                  <Input name="note" placeholder="Source or note" />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Button
                      name="action"
                      value={WebsitePolicyAction.ALLOW}
                      variant="success"
                      type="submit"
                    >
                      Add To Allow List
                    </Button>
                    <Button
                      name="action"
                      value={WebsitePolicyAction.BLOCK}
                      variant="secondary"
                      type="submit"
                    >
                      Add To Deny List
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            <div className="space-y-4">
              {[WebsitePolicyAction.ALLOW, WebsitePolicyAction.BLOCK].map((action) => {
                const rules = device.websitePolicyRules.filter(
                  (rule) => rule.action === action,
                );
                const title =
                  action === WebsitePolicyAction.ALLOW ? "ALLOW LIST" : "DENY LIST";

                return (
                  <Card key={action}>
                    <CardHeader>
                      <div className="flex items-center justify-between">
                        <div>
                          <CardTitle>{title}</CardTitle>
                          <CardDescription>
                            {rules.length} device-specific domains
                          </CardDescription>
                        </div>
                        <Badge
                          className={
                            action === WebsitePolicyAction.ALLOW
                              ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                              : "border border-rose-200 bg-rose-50 text-rose-700"
                          }
                        >
                          {action}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent>
                      <Table>
                        <thead>
                          <tr>
                            <Th>Domain</Th>
                            <Th>Source</Th>
                            <Th>Created Date</Th>
                            <Th>Actions</Th>
                          </tr>
                        </thead>
                        <tbody>
                          {rules.map((rule) => (
                            <tr key={rule.id}>
                              <Td className="font-medium text-slate-950">
                                {rule.domain}
                              </Td>
                              <Td>
                                <div>{rule.source}</div>
                                {rule.note ? (
                                  <div className="text-xs text-slate-500">
                                    {rule.note}
                                  </div>
                                ) : null}
                              </Td>
                              <Td>{formatDate(rule.createdAt)}</Td>
                              <Td>
                                <div className="flex flex-wrap gap-2">
                                  <form action={updateWebsitePolicyRuleAction}>
                                    <input type="hidden" name="ruleId" value={rule.id} />
                                    <input
                                      type="hidden"
                                      name="action"
                                      value={WebsitePolicyAction.ALLOW}
                                    />
                                    <Button size="sm" variant="success" type="submit">
                                      Allow
                                    </Button>
                                  </form>
                                  <form action={updateWebsitePolicyRuleAction}>
                                    <input type="hidden" name="ruleId" value={rule.id} />
                                    <input
                                      type="hidden"
                                      name="action"
                                      value={WebsitePolicyAction.BLOCK}
                                    />
                                    <Button size="sm" variant="secondary" type="submit">
                                      Block
                                    </Button>
                                  </form>
                                  <form action={deleteWebsitePolicyRuleAction}>
                                    <input type="hidden" name="ruleId" value={rule.id} />
                                    <Button size="sm" variant="destructive" type="submit">
                                      Remove
                                    </Button>
                                  </form>
                                </div>
                              </Td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                      {rules.length === 0 ? (
                        <p className="py-6 text-center text-sm text-slate-500">
                          No domains in this list.
                        </p>
                      ) : null}
                    </CardContent>
                  </Card>
                );
              })}

            </div>
          </section>
        </div>
      ) : null}

      {activeTab === "categories" ? (
        <section className="grid gap-4 lg:grid-cols-2">
          {orderedCategories.map((category) => {
            return (
              <Card key={category.key}>
                <CardHeader>
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <CardTitle>
                        {category.emoji} {category.name}
                      </CardTitle>
                      <CardDescription>{category.description}</CardDescription>
                    </div>
                    <div className="flex flex-col items-end gap-2">
                      <Badge
                        className={
                          category.enabled
                            ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                            : "border border-slate-200 bg-white/70 text-slate-700"
                        }
                      >
                        {category.enabled ? "Enabled" : "Disabled"}
                      </Badge>
                      {category.autoEnabled ? (
                        <Badge className="border border-sky-200 bg-sky-50 text-sky-700">
                          Required
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  {category.enabled ? (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
                      {category.autoEnabled
                        ? "Required safety filter. Per-client DNS rules active."
                        : "Per-client DNS rules active"}
                    </div>
                  ) : null}

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                      <p className="text-xs font-semibold uppercase text-slate-500">
                        Mode
                      </p>
                      <p className="mt-1 text-sm font-semibold text-slate-950">
                        {category.enforcementMode ===
                        CategoryEnforcementMode.PER_CLIENT_RULES
                          ? "Per-client rules"
                          : "Shared blocklist"}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {category.enforcementMode ===
                        CategoryEnforcementMode.PER_CLIENT_RULES
                          ? "Scoped to this device's Blocky hostname instance."
                          : "Uses shared DNS provider blocklist mode."}
                      </p>
                    </div>
                    <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                      <p className="text-xs font-semibold uppercase text-slate-500">
                        Server Blocklists
                      </p>
                      <p className="mt-1 text-xl font-semibold text-slate-950">
                        {category.sourceItems.length}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Blocky consumes source URLs directly; PhoneFilter does not
                        import every domain.
                      </p>
                    </div>
                    <div className="rounded-lg border border-white/60 bg-white/55 p-3">
                      <p className="text-xs font-semibold uppercase text-slate-500">
                        DNS Sync
                      </p>
                      <p className="mt-1 font-semibold text-slate-950">
                        {category.syncedToAdGuard ? "Synced" : "Not synced"}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Last sync: {formatDate(category.policy?.lastSyncedAt)}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      {category.sourceLabel}
                    </p>
                    {category.sourceItems.map((sourceItem) => {
                      return (
                        <div
                          key={`${category.key}-${sourceItem}`}
                          className="rounded-md border border-white/60 bg-white/45 px-3 py-2 text-xs text-slate-600"
                        >
                          <div className="break-all font-medium text-slate-800">
                            {sourceItem}
                          </div>
                          <div className="mt-1 text-slate-500">
                            {category.appNames?.length
                              ? "PhoneFilter uses the local app/domain map for this app."
                              : "Blocky consumes this server blocklist source through generated config."}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {category.syncMessage ? (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                      {category.syncMessage}
                    </p>
                  ) : null}

                  <p className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-700">
                    Category domains stay in server blocklist groups. PhoneFilter
                    assigns groups to this device&apos;s Blocky hostname instance without importing
                    every domain.
                  </p>

                  <div className="flex flex-wrap gap-2">
                    {!category.enabled ? (
                      <form action={enableDeviceCategoryAction}>
                        <input type="hidden" name="deviceId" value={device.id} />
                        <input type="hidden" name="categoryKey" value={category.key} />
                        <Button variant="success" type="submit">
                          Enable
                        </Button>
                      </form>
                    ) : null}
                    {category.enabled && !category.autoEnabled ? (
                      <form action={disableDeviceCategoryAction}>
                        <input type="hidden" name="deviceId" value={device.id} />
                        <input type="hidden" name="categoryKey" value={category.key} />
                        <Button variant="secondary" type="submit">
                          Disable
                        </Button>
                      </form>
                    ) : null}
                    {category.autoEnabled ? (
                      <p className="rounded-md bg-white/60 px-3 py-2 text-sm text-slate-600">
                        Always enabled for this device.
                      </p>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </section>
      ) : null}

      {activeTab === "logs" ? (
        <div className="space-y-6">
          <Card>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle>DNS logs for this device</CardTitle>
                <CardDescription>
                  {providerClientReady
                    ? `Imported from Blocky logs for ${blockyHostname}.`
                    : "Blocky hostname instance is pending; imported logs may be empty."}
                </CardDescription>
                <p className="mt-1 text-xs text-slate-500">
                  Last import: {formatDate(device.blockyLogLastImportedAt)}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <form action={importBlockyLogsAction}>
                  <input type="hidden" name="deviceId" value={device.id} />
                  <Button variant="secondary" size="sm" type="submit">
                    Import Blocky Logs Now
                  </Button>
                </form>
                <Link
                  href={`/admin/devices/${device.id}?tab=logs&technical=${includeTechnical ? "0" : "1"}`}
                  className={cn(buttonVariants({ variant: "secondary", size: "sm" }))}
                >
                  <ListFilter className="h-4 w-4" aria-hidden="true" />
                  {includeTechnical ? "Hide technical" : "Show technical"}
                </Link>
              </div>
            </div>
            {query?.blockyLogs === "imported" ? (
              <p className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
                Blocky logs imported for this device.
              </p>
            ) : null}
            {device.blockyLogImportError ? (
              <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                {device.blockyLogImportError}
              </p>
            ) : null}
          </Card>

          <Card>
            <CardContent>
              <Table>
                <thead>
                  <tr>
                    <Th>Timestamp</Th>
                    <Th>Domain</Th>
                    <Th>Allowed/Blocked</Th>
                    <Th>Block Reason</Th>
                    <Th>Source</Th>
                    <Th>Requestable</Th>
                    <Th>Actions</Th>
                  </tr>
                </thead>
                <tbody>
                  {dnsLogs.map((entry) => (
                    <tr key={entry.id}>
                      <Td>{formatDate(entry.timestamp)}</Td>
                      <Td className="font-medium text-slate-950">{entry.domain}</Td>
                      <Td>
                        <Badge className={dnsBadgeClass(entry.status)}>
                          {entry.status}
                        </Badge>
                      </Td>
                      <Td>
                        {entry.blockReason ?? entry.reason ?? "Processed"}
                        {entry.technical ? (
                          <div className="text-xs text-slate-500">Technical request</div>
                        ) : null}
                      </Td>
                      <Td>{entry.source}</Td>
                      <Td>{entry.status === "BLOCKED" && !entry.technical ? "Yes" : "No"}</Td>
                      <Td>
                        <div className="flex flex-wrap gap-2">
                          <form action={createDeviceWebsitePolicyRuleAction}>
                            <input type="hidden" name="deviceId" value={device.id} />
                            <input type="hidden" name="domain" value={entry.domain} />
                            <input
                              type="hidden"
                              name="action"
                              value={WebsitePolicyAction.ALLOW}
                            />
                            <Button size="sm" variant="success" type="submit">
                              Allow
                            </Button>
                          </form>
                          <form action={createDeviceWebsitePolicyRuleAction}>
                            <input type="hidden" name="deviceId" value={device.id} />
                            <input type="hidden" name="domain" value={entry.domain} />
                            <input
                              type="hidden"
                              name="action"
                              value={WebsitePolicyAction.BLOCK}
                            />
                            <Button size="sm" variant="secondary" type="submit">
                              Block
                            </Button>
                          </form>
                          <form action={createWebsiteRequestFromLogAction}>
                            <input type="hidden" name="deviceId" value={device.id} />
                            <input type="hidden" name="domain" value={entry.domain} />
                            <Button size="sm" variant="secondary" type="submit">
                              Create Request
                            </Button>
                          </form>
                        </div>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              {dnsLogs.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">
                  No imported Blocky logs yet. Click Import Blocky Logs Now after
                  the device has made DNS requests.
                </p>
              ) : null}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {activeTab === "profile" ? (
        <div className="space-y-6">
          {query?.enrollment === "created" ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
              Enrollment profile generated for this device.
            </div>
          ) : null}
          {query?.setup === "complete" ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
              Device enrollment setup completed.
            </div>
          ) : null}
          {query?.setup === "waiting" ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              {query.message ?? "Waiting for enrollment."}
            </div>
          ) : null}
          {query?.setup === "error" ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {query.message ?? "Device enrolled, but managed setup needs attention."}
            </div>
          ) : null}
          {query?.profileError ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {query.profileError}
            </div>
          ) : null}
          {query?.dnsProfile === "queued" ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
              <p>{query.message ?? "DNS profile queued."}</p>
              {query.serverUrl ? (
                <p className="mt-1 break-all font-mono text-xs">
                  {query.serverUrl}
                </p>
              ) : null}
            </div>
          ) : null}
          {query?.dnsProfile === "status" ? (
            <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-700">
              {query.message ?? "DNS command status refreshed."}
            </div>
          ) : null}
          {query?.dnsProfile === "decoded" ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
              <p>{query.message ?? "DNS profile payload decoded."}</p>
              {query.serverUrl ? (
                <p className="mt-1 break-all font-mono text-xs">
                  {query.serverUrl}
                </p>
              ) : null}
            </div>
          ) : null}
          {query?.dnsProfile === "error" ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {query.message ?? "DNS profile could not be pushed."}
            </div>
          ) : null}
          {query?.blockySync ? (
            <div
              className={cn(
                "rounded-lg border px-4 py-3 text-sm",
                query.blockySync === "error"
                  ? "border-rose-200 bg-rose-50 text-rose-700"
                  : "border-emerald-200 bg-emerald-50 text-emerald-800",
              )}
            >
              {query.message ?? "Blocky config sync completed."}
            </div>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>Profile / Enrollment</CardTitle>
              <CardDescription>
                Install the MDM enrollment profile first. After enrollment, PhoneFilter
                pushes DNS settings and the Web Clip through MicroMDM.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                  <p className="text-sm text-slate-600">Device setup</p>
                  <p className="mt-2 font-semibold text-slate-950">
                    {setupDisplay}
                  </p>
                </div>
                <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                  <p className="text-sm text-slate-600">MDM</p>
                  <p className="mt-2 font-semibold text-slate-950">
                    {mdmDisplay}
                  </p>
                  <p className="mt-1 break-all text-xs text-slate-500">
                    {device.mdmUdid ?? device.udid ?? "Waiting for UDID"}
                  </p>
                </div>
                <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                  <p className="text-sm text-slate-600">DNS hostname</p>
                  <p className="mt-2 font-semibold text-slate-950">
                    {providerClientReady ? "Ready" : "Pending"}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {blockyHostname ?? "Generated on next DNS sync"}
                  </p>
                </div>
                <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                  <p className="text-sm text-slate-600">Managed payloads</p>
                  <p className="mt-2 font-semibold text-slate-950">
                    {managedDnsPayloadReady
                      ? "DNS Installed"
                      : providerClientReady
                        ? `DNS ${dnsPayloadDisplay}`
                        : "Waiting for Blocky"}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Web Clip {webClipPayloadDisplay}
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                <p className="text-sm font-semibold text-slate-950">
                  Managed encrypted DNS
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  MicroMDM installs one PhoneFilter DNS Settings profile. Keep
                  using that same profile; readiness comes from live Blocky health
                  checks and observed DNS traffic.
                </p>
                <p className="mt-3 break-all rounded-md bg-white/70 px-3 py-2 font-mono text-xs text-slate-800">
                  {deviceDohUrl ?? "DNS DoH URL is not configured"}
                </p>
                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  {[
                    ["Blocky config exists", blockyHealth?.configExists ? "Yes" : "No"],
                    ["Blocky config valid", blockyHealth?.configValid ? "Yes" : "No"],
                    ["Blocky DNS serving", blockyHealth?.dnsHealthy ? "Yes" : "No"],
                    ["Blocky DoH health", blockyHealth?.dohHealthy ? "Yes" : "No"],
                    ["Current ServerURL", deviceDohUrl ?? "Not configured"],
                    ["Last pushed ServerURL", latestDnsProfileServerUrl ?? "Not pushed yet"],
                    [
                      "Decoded payload ServerURL",
                      latestDnsProfileDecodedServerUrl ?? "Not recorded",
                    ],
                    [
                      "Latest DNS command UUID",
                      latestDnsProfileCommand?.commandUuid ??
                        device.dnsPayloadCommandUuid ??
                        "None",
                    ],
                    [
                      "Latest DNS command status",
                      latestDnsProfileCommand?.status ?? "None",
                    ],
                    [
                      "Last delivery check",
                      typeof latestDnsDeliveryDiagnostics?.checkedAt === "string"
                        ? formatDate(new Date(latestDnsDeliveryDiagnostics.checkedAt))
                        : latestDnsProfileCommand?.acknowledgedAt
                          ? formatDate(latestDnsProfileCommand.acknowledgedAt)
                          : "Not checked",
                    ],
                    ["Profile XML SHA-256", latestDnsProfileXmlHash ?? "Not recorded"],
                    ["DNS traffic observed", dnsTrafficObserved ? "Yes" : "No"],
                    ["MicroMDM error", latestDnsCommandError ?? "None"],
                    [
                      "Last rebuild",
                      device.blockyLastRebuiltAt
                        ? formatDate(device.blockyLastRebuiltAt)
                        : "Never",
                    ],
                    [
                      "Last validation",
                      device.blockyLastValidatedAt
                        ? formatDate(device.blockyLastValidatedAt)
                        : "Never",
                    ],
                  ].map(([label, value]) => (
                    <div
                      key={label}
                      className="rounded-md border border-white/60 bg-white/60 p-3"
                    >
                      <p className="text-xs font-semibold uppercase text-slate-500">
                        {label}
                      </p>
                      <p className="mt-1 break-all font-mono text-xs text-slate-800">
                        {value}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                <p className="text-sm font-semibold text-slate-950">
                  Setup checklist
                </p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {[
                    { done: device.mdmEnrolled, label: "MDM enrolled" },
                    { done: Boolean(blockyHealth?.configExists), label: "Blocky config file exists" },
                    { done: Boolean(blockyHealth?.configValid), label: "Blocky config validates" },
                    { done: Boolean(blockyHealth?.dnsHealthy), label: "Blocky DNS serving" },
                    { done: Boolean(blockyHealth?.dohHealthy), label: "Blocky DoH responding" },
                    { done: managedDnsPayloadReady, label: `DNS payload ${managedDnsPayloadReady ? "installed" : dnsPayloadDisplay.toLowerCase()}` },
                    { done: dnsTrafficObserved, label: "DNS traffic observed in Blocky logs" },
                    { done: device.webClipPayloadStatus !== "FAILED", label: `Web Clip payload ${webClipPayloadDisplay.toLowerCase()}` },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="flex items-center gap-2 rounded-md bg-white/60 px-3 py-2 text-sm text-slate-700"
                    >
                      <span
                        className={cn(
                          "h-2.5 w-2.5 rounded-full",
                          item.done ? "bg-emerald-500" : "bg-amber-400",
                        )}
                      />
                      <span>{item.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              {device.setupError ? (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                  {device.setupError}
                </div>
              ) : null}

              <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-700">
                <p className="font-semibold">Install this profile on the device.</p>
                <p className="mt-1">
                  On iPhone or iPad: open the downloaded profile, go to Settings,
                  Profile Downloaded, install, then return here.
                </p>
                <p className="mt-2">
                  Normal DNS setup: Rebuild / Sync Blocky Config, Push/Reinstall
                  DNS Profile, then Observe DNS Traffic.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <form
                  action={`/admin/devices/${device.id}/profile/create`}
                  method="post"
                >
                  <Button type="submit">
                    <FileCog className="h-4 w-4" aria-hidden="true" />
                    Create Enrollment Profile
                  </Button>
                </form>
                {latestEnrollmentProfile ? (
                  <Link
                    href={`/api/devices/${device.id}/enrollment-profile/download`}
                    className={cn(buttonVariants({ variant: "secondary" }))}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    Download Enrollment Profile
                  </Link>
                ) : null}
                <form action={checkMdmEnrollmentAction}>
                  <input type="hidden" name="deviceId" value={device.id} />
                  <Button variant="success" type="submit">
                    I installed it on the device
                  </Button>
                </form>
                <form action={rebuildSyncBlockyConfigAction}>
                  <input type="hidden" name="deviceId" value={device.id} />
                  <input
                    type="hidden"
                    name="redirectTo"
                    value={`/admin/devices/${device.id}?tab=profile`}
                  />
                  <Button type="submit" variant="success">
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    Rebuild / Sync Blocky Config
                  </Button>
                </form>
                <form action={pushDnsProfileAction}>
                  <input type="hidden" name="deviceId" value={device.id} />
                  <Button type="submit" variant="secondary">
                    <Wifi className="h-4 w-4" aria-hidden="true" />
                    Push/Reinstall DNS Profile
                  </Button>
                </form>
                <form action={refreshDnsProfileCommandStatusAction}>
                  <input type="hidden" name="deviceId" value={device.id} />
                  <Button type="submit" variant="secondary">
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    Refresh DNS Command Status
                  </Button>
                </form>
                <form action={decodeLatestDnsProfilePayloadAction}>
                  <input type="hidden" name="deviceId" value={device.id} />
                  <Button type="submit" variant="secondary">
                    <FileSearch className="h-4 w-4" aria-hidden="true" />
                    Decode Latest DNS Payload
                  </Button>
                </form>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>MicroMDM enrollment check</CardTitle>
              <CardDescription>
                PhoneFilter checks MicroMDM server-side. If automatic matching fails,
                choose the enrolled device here.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <tbody>
                  <tr>
                    <Th>MicroMDM</Th>
                    <Td>{mdmEnrollmentCandidates.message}</Td>
                  </tr>
                  <tr>
                    <Th>UDID</Th>
                    <Td className="break-all">{device.mdmUdid ?? device.udid ?? "Pending"}</Td>
                  </tr>
                  <tr>
                    <Th>Serial</Th>
                    <Td className="break-all">{device.serialNumber ?? "Pending"}</Td>
                  </tr>
                  <tr>
                    <Th>Last check-in</Th>
                    <Td>{formatDate(device.mdmLastCheckIn ?? device.lastMdmCheckIn)}</Td>
                  </tr>
                </tbody>
              </Table>

              {visibleEnrollmentCandidates.length > 0 ? (
                <div className="mt-4 space-y-2">
                  {visibleEnrollmentCandidates.map((candidate) => (
                    <div
                      key={candidate.udid}
                      className="flex flex-col gap-3 rounded-lg border border-white/60 bg-white/55 p-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <p className="break-all font-medium text-slate-950">
                          {candidate.deviceName ?? candidate.serialNumber ?? candidate.udid}
                        </p>
                        <p className="break-all text-xs text-slate-500">
                          {candidate.udid}
                        </p>
                      </div>
                      <Badge
                        className={
                          candidateMatchesDevice(device, candidate) ||
                          device.mdmEnrolled ||
                          derivedSetupComplete
                            ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                            : "border border-slate-200 bg-white/70 text-slate-700"
                        }
                      >
                        {candidateMatchesDevice(device, candidate) ||
                        device.mdmEnrolled ||
                        derivedSetupComplete
                          ? "Already linked"
                          : "Detected"}
                      </Badge>
                    </div>
                  ))}
                </div>
              ) : !derivedSetupComplete ? (
                <p className="py-6 text-center text-sm text-slate-500">
                  No enrolled MicroMDM devices were returned yet.
                </p>
              ) : null}
            </CardContent>
          </Card>

          <details className="glass-shell rounded-lg p-5">
            <summary className="cursor-pointer text-base font-semibold text-slate-950">
              Advanced / Debug
            </summary>
            <div className="mt-5 grid gap-6 xl:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>MDM technical state</CardTitle>
                  <CardDescription>
                    Raw MicroMDM status, command UUIDs, and Apple identifiers.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <tbody>
                      <tr>
                        <Th>MicroMDM</Th>
                        <Td>{mdmConnection.message}</Td>
                      </tr>
                      <tr>
                        <Th>UDID</Th>
                        <Td className="break-all">{device.udid ?? "Unknown"}</Td>
                      </tr>
                      <tr>
                        <Th>Serial</Th>
                        <Td className="break-all">{device.serialNumber ?? "Unknown"}</Td>
                      </tr>
                      <tr>
                        <Th>DNS command</Th>
                        <Td className="break-all">{device.dnsPayloadCommandUuid ?? "None"}</Td>
                      </tr>
                      <tr>
                        <Th>Web Clip command</Th>
                        <Td className="break-all">{device.webClipCommandUuid ?? "None"}</Td>
                      </tr>
                      <tr>
                        <Th>Last MDM push</Th>
                        <Td>{formatDate(device.lastMdmPush ?? latestMdmCommand?.updatedAt)}</Td>
                      </tr>
                    </tbody>
                  </Table>
                </CardContent>
              </Card>

              {canManualLinkEnrollment &&
              mdmEnrollmentCandidates.devices.length > 0 ? (
                <Card>
                  <CardHeader>
                    <CardTitle>Manual MicroMDM link</CardTitle>
                    <CardDescription>
                      Debug fallback only. Normal setup auto-links by matching
                      UDID, serial, device code, or the only returned candidate.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-2">
                      {mdmEnrollmentCandidates.devices.slice(0, 8).map((candidate) => (
                        <form
                          key={candidate.udid}
                          action={checkMdmEnrollmentAction}
                          className="flex flex-col gap-3 rounded-lg border border-white/60 bg-white/55 p-3 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <input type="hidden" name="deviceId" value={device.id} />
                          <input
                            type="hidden"
                            name="candidate"
                            value={JSON.stringify(candidate)}
                          />
                          <div className="min-w-0">
                            <p className="break-all font-medium text-slate-950">
                              {candidate.deviceName ??
                                candidate.serialNumber ??
                                candidate.udid}
                            </p>
                            <p className="break-all text-xs text-slate-500">
                              {candidate.udid}
                            </p>
                          </div>
                          <Button size="sm" variant="secondary" type="submit">
                            Link this device
                          </Button>
                        </form>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              ) : null}

              <Card>
                <CardHeader>
                  <CardTitle>Enrollment profile metadata</CardTitle>
                  <CardDescription>
                    Stored MDM enrollment profile for this device.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {latestEnrollmentProfile ? (
                    <Table>
                      <tbody>
                        <tr>
                          <Th>Name</Th>
                          <Td>{latestEnrollmentProfile.profileName}</Td>
                        </tr>
                        <tr>
                          <Th>Identifier</Th>
                          <Td>{latestEnrollmentProfile.profileIdentifier}</Td>
                        </tr>
                        <tr>
                          <Th>Version</Th>
                          <Td>{latestEnrollmentProfile.version}</Td>
                        </tr>
                        <tr>
                          <Th>Created</Th>
                          <Td>{formatDate(latestEnrollmentProfile.createdAt)}</Td>
                        </tr>
                        <tr>
                          <Th>Downloaded</Th>
                          <Td>{formatDate(latestEnrollmentProfile.downloadedAt)}</Td>
                        </tr>
                      </tbody>
                    </Table>
                  ) : (
                    <p className="py-6 text-center text-sm text-slate-500">
                      No MDM enrollment profile has been generated yet.
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>
          </details>
        </div>
      ) : null}

      {activeTab === "settings" ? (
        <div className="grid gap-6 xl:grid-cols-[1fr_1fr]">
          {query?.blockySync ? (
            <div
              className={cn(
                "rounded-lg border px-4 py-3 text-sm xl:col-span-2",
                query.blockySync === "error"
                  ? "border-rose-200 bg-rose-50 text-rose-700"
                  : "border-emerald-200 bg-emerald-50 text-emerald-800",
              )}
            >
              {query.message ?? "Blocky config sync completed."}
            </div>
          ) : null}
          <Card>
            <CardHeader>
              <CardTitle>Device settings</CardTitle>
              <CardDescription>
                Edit the device display name. Technical identifiers are read-only.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <form action={updateDeviceSettingsAction} className="space-y-4">
                <input type="hidden" name="deviceId" value={device.id} />
                <div className="space-y-2">
                  <Label htmlFor="deviceName">Device display name</Label>
                  <Input
                    id="deviceName"
                    name="deviceName"
                    defaultValue={device.deviceName}
                    required
                  />
                </div>
                <Button type="submit">Save display name</Button>
              </form>

              <div className="grid gap-3 md:grid-cols-2">
                {[
                  ["Owner", device.owner.displayName],
                  ["Device code", device.deviceCode],
                  ["Platform", device.platform],
                  ["Serial", device.serialNumber ?? "Not set"],
                  ["UDID", device.udid ?? "Not set"],
                  ["DNS identity", generatedClientName],
                  ["Current DNS ServerURL", deviceDohUrl ?? "Not configured"],
                  [
                    "Latest DNS command UUID",
                    latestDnsProfileCommand?.commandUuid ??
                      device.dnsPayloadCommandUuid ??
                      "None",
                  ],
                  ["Last pushed DNS ServerURL", latestDnsProfileServerUrl ?? "Not pushed yet"],
                  ["Blocky hostname", blockyHostname ?? "Pending"],
                  ["Blocky HTTP port", blockyHttpPort ? String(blockyHttpPort) : "Pending"],
                  [
                    "Blocky DNS test port",
                    blockyDnsTestPort ? String(blockyDnsTestPort) : "Pending",
                  ],
                  ["Blocky log import", formatDate(device.blockyLogLastImportedAt)],
                  ["MicroMDM UDID", device.mdmUdid ?? "Not linked"],
                ].map(([label, value]) => (
                  <div
                    key={label}
                    className="rounded-lg border border-white/60 bg-white/55 p-4"
                  >
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      {label}
                    </p>
                    <p className="mt-1 break-all font-medium text-slate-950">
                      {value}
                    </p>
                  </div>
                ))}
              </div>

              <details className="rounded-lg border border-white/60 bg-white/55 p-4">
                <summary className="cursor-pointer font-semibold text-slate-950">
                  Advanced / Debug
                </summary>
                <form action={updateDeviceSettingsAction} className="mt-4 space-y-4">
                  <input type="hidden" name="deviceId" value={device.id} />
                  <input type="hidden" name="deviceName" value={device.deviceName} />
                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="deviceCode">Device code</Label>
                      <Input
                        id="deviceCode"
                        name="deviceCode"
                        defaultValue={device.deviceCode}
                        required
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="platform">Platform</Label>
                      <Input
                        id="platform"
                        name="platform"
                        defaultValue={device.platform}
                        required
                      />
                    </div>
                  </div>
                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="serialNumber">Serial</Label>
                      <Input
                        id="serialNumber"
                        name="serialNumber"
                        defaultValue={device.serialNumber ?? ""}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="udid">UDID</Label>
                      <Input id="udid" name="udid" defaultValue={device.udid ?? ""} />
                    </div>
                  </div>
                  <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="ownerUserId">Owner</Label>
                    <Select
                      id="ownerUserId"
                      name="ownerUserId"
                      defaultValue={device.ownerUserId}
                    >
                      {users.map((user) => (
                        <option key={user.id} value={user.id}>
                          {user.displayName}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="status">Status</Label>
                    <Select id="status" name="status" defaultValue={device.status}>
                      {Object.values(DeviceStatus).map((status) => (
                        <option key={status} value={status}>
                          {status}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>
                  <Button variant="secondary" type="submit">
                    Save technical settings
                  </Button>
                </form>
              </details>

              <div className="space-y-3 rounded-lg border border-white/60 bg-white/55 p-4">
                <div>
                  <p className="text-sm font-semibold text-slate-950">
                    MDM fields
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Read-only for now. Use MicroMDM enrollment/check-in data to update
                    these fields later.
                  </p>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Provider
                    </p>
                    <p className="mt-1 font-medium text-slate-950">
                      {device.mdmProvider ?? "micromdm"}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Enrollment status
                    </p>
                    <p className="mt-1 font-medium text-slate-950">
                      {device.mdmEnrollmentStatus ?? device.mdmStatus}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Token
                    </p>
                    <p className="mt-1 font-medium text-slate-950">
                      {device.mdmToken || device.deviceToken ? "Present" : "Missing"}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Push magic
                    </p>
                    <p className="mt-1 font-medium text-slate-950">
                      {device.mdmPushMagic || device.pushMagic ? "Present" : "Missing"}
                    </p>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>DNS provider automation</CardTitle>
                <CardDescription>
                  PhoneFilter gives this device a unique DNS hostname. Nginx routes
                  that hostname to this device&apos;s Blocky instance.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-3">
                  <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Status
                    </p>
                    <Badge
                      className={
                        providerClientReady
                          ? "mt-2 border border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "mt-2 border border-amber-200 bg-amber-50 text-amber-800"
                      }
                    >
                      {providerClientReady ? "Ready" : "Pending"}
                    </Badge>
                    {!providerClientReady ? (
                      <p className="mt-2 text-sm text-amber-800">
                        Run DNS sync to generate the hostname, config path, and port
                        for this device.
                      </p>
                    ) : null}
                    <form action={rebuildSyncBlockyConfigAction} className="mt-3">
                      <input type="hidden" name="deviceId" value={device.id} />
                      <input
                        type="hidden"
                        name="redirectTo"
                        value={`/admin/devices/${device.id}?tab=settings`}
                      />
                      <Button type="submit" variant="success">
                        <RefreshCw className="h-4 w-4" aria-hidden="true" />
                        Rebuild / Sync Blocky Config
                      </Button>
                    </form>
                  </div>
                  <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Device DNS hostname
                    </p>
                    <p className="mt-1 break-all font-medium text-slate-950">
                      {blockyHostname ?? "Pending"}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      This is the hostname used in the Apple DNS profile.
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      DNS URL pushed by MDM
                    </p>
                    <p className="mt-1 break-all font-mono text-xs text-slate-950">
                      {deviceDohUrl ?? "DNS DoH URL is not configured"}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Device identity comes from the hostname, not from client IP
                      or `/dns-query/deviceCode`.
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Nginx upstream
                    </p>
                    <p className="mt-1 break-all font-mono text-xs text-slate-950">
                      {blockyHttpPort ? `127.0.0.1:${blockyHttpPort}` : "Pending"}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Diagnostic DNS port: {blockyDnsTestPort ?? "Pending"}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Config path
                    </p>
                    <p className="mt-1 break-all font-mono text-xs text-slate-950">
                      {blockyConfigPath ?? "Pending"}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/60 bg-white/55 p-4">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Query log path
                    </p>
                    <p className="mt-1 break-all font-mono text-xs text-slate-950">
                      {blockyLogPath ?? "Pending"}
                    </p>
                  </div>
                  <div className="grid gap-3 md:grid-cols-2">
                    {[
                      ["Config exists", blockyHealth?.configExists ? "Yes" : "No"],
                      ["Config valid", blockyHealth?.configValid ? "Yes" : "No"],
                      ["Service", blockyHealth?.serviceRunning ? "Running" : "Not running"],
                      ["DoH health", blockyHealth?.dohHealthy ? "Pass" : "Fail"],
                      ["DNS listener", blockyHealth?.dnsHealthy ? "Pass" : "Fail"],
                      ["Wildcard test", blockyHealth?.wildcardBlocked ? "Blocked" : "Not blocked"],
                      [
                        "Last rebuild",
                        device.blockyLastRebuiltAt
                          ? formatDate(device.blockyLastRebuiltAt)
                          : "Never",
                      ],
                      [
                        "Last sync",
                        device.blockyLastSyncedAt
                          ? formatDate(device.blockyLastSyncedAt)
                          : "Never",
                      ],
                      [
                        "Last validation",
                        device.blockyLastValidatedAt
                          ? formatDate(device.blockyLastValidatedAt)
                          : "Never",
                      ],
                    ].map(([label, value]) => (
                      <div
                        key={String(label)}
                        className="rounded-lg border border-white/60 bg-white/55 p-4"
                      >
                        <p className="text-xs font-semibold uppercase text-slate-500">
                          {String(label)}
                        </p>
                        <p className="mt-1 break-all font-mono text-xs text-slate-950">
                          {String(value)}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                <form
                  action={testBlockyResolutionAction}
                  className="space-y-4 rounded-lg border border-white/60 bg-white/55 p-4"
                >
                  <input type="hidden" name="deviceId" value={device.id} />
                  <div className="grid gap-3 md:grid-cols-[1fr_auto] md:items-end">
                    <div className="space-y-2">
                      <Label htmlFor="blockyTestDomain">Test Blocky resolution</Label>
                      <Input
                        id="blockyTestDomain"
                        name="domain"
                        defaultValue="pornhub.com"
                        required
                      />
                    </div>
                    <Button type="submit" variant="secondary">
                      Test Blocky Resolution
                    </Button>
                  </div>
                </form>

                {query?.blocky === "updated" ? (
                  <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
                    Blocky hostname instance saved and DNS config sync requested.
                  </p>
                ) : null}

                {query?.blockyTest === "1" && blockyDiagnostic ? (
                  <div className="space-y-3 rounded-lg border border-white/60 bg-white/55 p-4">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="font-semibold text-slate-950">
                          Blocky resolution test
                        </p>
                        <p className="text-sm text-slate-600">
                          Domain: {String(blockyDiagnostic.domain ?? "unknown")}
                        </p>
                      </div>
                      <Badge
                        className={
                          blockyDiagnostic.blocked
                            ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                            : "border border-rose-200 bg-rose-50 text-rose-700"
                        }
                      >
                        {blockyDiagnostic.blocked ? "BLOCKED" : "RESOLVED"}
                      </Badge>
                    </div>
                    {Array.isArray(blockyDiagnostic.warnings) &&
                    blockyDiagnostic.warnings.length > 0 ? (
                      <div className="space-y-2">
                        {blockyDiagnostic.warnings.map((warning) => (
                          <p
                            key={String(warning)}
                            className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800"
                          >
                            {String(warning)}
                          </p>
                        ))}
                      </div>
                    ) : null}
                    <div className="grid gap-3 md:grid-cols-2">
                      {[
                        ["Blocky version", blockyDiagnostic.version],
                        ["Validate config", blockyDiagnostic.validateConfig],
                        ["Hostname", blockyDiagnostic.hostname],
                        ["Service", blockyDiagnostic.serviceName],
                        ["HTTP port", blockyDiagnostic.port],
                        ["DNS test port", blockyDiagnostic.diagnosticDnsPort],
                        ["Config path", blockyDiagnostic.configPath],
                        ["Query log path", blockyDiagnostic.logPath],
                        ["DNS result", blockyDiagnostic.digShort],
                        ["Wildcard domain", blockyDiagnostic.wildcardDomain],
                        ["Wildcard result", blockyDiagnostic.wildcardDigShort],
                        [
                          "Wildcard blocked",
                          blockyDiagnostic.wildcardBlocked ? "Yes" : "No",
                        ],
                        ["Client IP", blockyDiagnostic.queryLogClientIp],
                        ["Client names", blockyDiagnostic.queryLogClientNames],
                        [
                          "Config has device",
                          blockyDiagnostic.storedConfigContainsDeviceCode ? "Yes" : "No",
                        ],
                        [
                          "Config has domain",
                          blockyDiagnostic.storedConfigContainsDomain ? "Yes" : "No",
                        ],
                      ].map(([label, value]) => (
                        <div
                          key={String(label)}
                          className="rounded-md border border-white/60 bg-white/60 p-3"
                        >
                          <p className="text-xs font-semibold uppercase text-slate-500">
                            {String(label)}
                          </p>
                          <p className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-slate-800">
                            {String(value ?? "None")}
                          </p>
                        </div>
                      ))}
                    </div>
                    <details className="rounded-md border border-white/60 bg-white/60 p-3">
                      <summary className="cursor-pointer text-sm font-semibold text-slate-950">
                        Raw Blocky service/log details
                      </summary>
                      <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap text-xs text-slate-700">
                        {String(blockyDiagnostic.serviceStatus ?? "")}
                        {"\n\nLatest log line:\n"}
                        {String(blockyDiagnostic.latestLogLine ?? "None")}
                        {"\n\nLatest wildcard log line:\n"}
                        {String(blockyDiagnostic.latestWildcardLogLine ?? "None")}
                      </pre>
                    </details>
                  </div>
                ) : null}
              </CardContent>
            </Card>

            <details className="glass-shell rounded-lg p-5">
              <summary className="cursor-pointer text-base font-semibold text-slate-950">
                Advanced / Debug
              </summary>
              <div className="mt-5 space-y-6">
                <Card>
                  <CardHeader>
                    <CardTitle>Manual DNS profile debug</CardTitle>
                    <CardDescription>
                      Diagnostic fallback only. The normal PhoneFilter workflow uses
                      the MDM-installed PhoneFilter DNS profile.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="flex flex-wrap gap-2">
                      <form action={createManualDnsProfileAction}>
                        <input type="hidden" name="deviceId" value={device.id} />
                        <Button type="submit" variant="secondary">
                          <FileCog className="h-4 w-4" aria-hidden="true" />
                          Create Manual DNS Profile
                        </Button>
                      </form>
                      {latestHelperProfile ? (
                        <Link
                          href={`/api/devices/${device.id}/profile/download`}
                          className={cn(buttonVariants({ variant: "secondary" }))}
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                          Download Manual DNS Profile
                        </Link>
                      ) : null}
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>Legacy AdGuard client tools</CardTitle>
                    <CardDescription>
                      Debug only. Blocky mode uses the device hostname and per-device
                      instance shown above.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <form action={createOrUpdateAdGuardClientForDeviceAction}>
                      <input type="hidden" name="deviceId" value={device.id} />
                      <Button type="submit">
                        <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                        Retry automatic client setup
                      </Button>
                    </form>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Manual client override</CardTitle>
                    <CardDescription>
                      Debug-only escape hatch for old AdGuard client rows.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <form action={saveAdGuardClientLinkAction} className="space-y-4">
                      <input type="hidden" name="deviceId" value={device.id} />
                      <div className="grid gap-3 md:grid-cols-2">
                        <Input
                          name="clientName"
                          defaultValue={device.adguardClientName ?? generatedClientName}
                          required
                        />
                        <Input
                          name="clientId"
                          defaultValue={device.adguardClientId ?? device.deviceCode}
                          placeholder="ClientID"
                        />
                      </div>
                      <Button variant="secondary" type="submit">
                        Save debug override
                      </Button>
                    </form>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Legacy configured AdGuard clients</CardTitle>
                    <CardDescription>
                      Delete stale configured clients from AdGuard Home when needed.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {clientsResult.error ? (
                      <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                        {clientsResult.error}
                      </p>
                    ) : null}
                    <Table>
                      <thead>
                        <tr>
                          <Th>Name</Th>
                          <Th>Identifiers</Th>
                          <Th>Delete</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {clientsResult.clients.map((client) => (
                          <tr key={client.name}>
                            <Td className="font-medium text-slate-950">
                              {client.name}
                            </Td>
                            <Td>{client.ids?.join(", ") || "No identifiers"}</Td>
                            <Td>
                              <form action={deleteAdGuardClientAction}>
                                <input type="hidden" name="deviceId" value={device.id} />
                                <input type="hidden" name="clientName" value={client.name} />
                                <Button variant="destructive" size="sm" type="submit">
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                  {device.adguardClientName === client.name
                                    ? "Delete & unlink"
                                    : "Delete"}
                                </Button>
                              </form>
                            </Td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </CardContent>
                </Card>
              </div>
            </details>
          </div>
        </div>
      ) : null}
    </div>
  );
}
