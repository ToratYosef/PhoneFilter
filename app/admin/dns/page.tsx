import {
  clearOldCategoryCacheAction,
  cleanupPhoneFilterCategoryBlocklistsAction,
  importBlockyLogsAction,
  rebuildSyncBlockyConfigAction,
  restartBlockyInstancesAction,
  runPendingSyncJobsAction,
  validateBlockyConfigsAction,
  validateBlockyDohEndpointsAction,
} from "@/app/actions/admin";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, Td, Th } from "@/components/ui/table";
import { StatusBadge } from "@/components/status-badge";
import { BackgroundJobStatus, DnsStatus } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { dnsProviderDisplayName } from "@/lib/dns/provider";
import { getBlockyFleetHealth } from "@/lib/dns/blocky-provider";
import { cn, formatDate } from "@/lib/utils";

function topDomains(
  queries: Array<{ domain: string; status: DnsStatus }>,
  status: DnsStatus,
) {
  const counts = new Map<string, number>();

  for (const query of queries) {
    if (query.status === status) {
      counts.set(query.domain, (counts.get(query.domain) ?? 0) + 1);
    }
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
}

export default async function AdminDnsPage({
  searchParams,
}: {
  searchParams?: Promise<{
    blockyDoh?: string;
    blockyRestart?: string;
    blockySync?: string;
    blockyValidate?: string;
    message?: string;
  }>;
}) {
  const query = await searchParams;
  const queries = await prisma.dnsQuery.findMany({
    include: {
      device: {
        include: { owner: true },
      },
    },
    orderBy: { timestamp: "desc" },
    take: 500,
  });
  const dnsPolicyChanges = await prisma.dnsPolicyChange.findMany({
    include: { device: true },
    orderBy: { createdAt: "desc" },
    take: 8,
  });
  const [websiteRuleCount, appDomainMappingCount, pendingJobCount, recentJobs] =
    await Promise.all([
    prisma.websitePolicyRule.count(),
    prisma.appDomainMapping.count(),
    prisma.backgroundJob.count({
      where: { status: BackgroundJobStatus.QUEUED },
    }),
    prisma.backgroundJob.findMany({
      include: { device: true },
      orderBy: { updatedAt: "desc" },
      take: 8,
    }),
  ]);

  const blocked = queries.filter((query) => query.status === DnsStatus.BLOCKED);
  const allowed = queries.filter((query) => query.status === DnsStatus.ALLOWED);
  const topBlocked = topDomains(queries, DnsStatus.BLOCKED);
  const topAllowed = topDomains(queries, DnsStatus.ALLOWED);
  const dnsProvider = dnsProviderDisplayName();
  const blockyFleetHealth = await getBlockyFleetHealth();

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-medium text-slate-600">Admin</p>
          <h1 className="mt-1 text-3xl font-semibold text-slate-950">DNS</h1>
          <p className="mt-2 text-sm text-slate-600">
            DNS Provider: {dnsProvider}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <form action={rebuildSyncBlockyConfigAction}>
            <input type="hidden" name="redirectTo" value="/admin/dns" />
            <Button type="submit" variant="success">
              Rebuild All Blocky Configs
            </Button>
          </form>
          <form action={validateBlockyConfigsAction}>
            <input type="hidden" name="redirectTo" value="/admin/dns" />
            <Button variant="secondary" type="submit">
              Validate All Configs
            </Button>
          </form>
          <form action={restartBlockyInstancesAction}>
            <input type="hidden" name="redirectTo" value="/admin/dns" />
            <Button variant="secondary" type="submit">
              Restart All Blocky Instances
            </Button>
          </form>
          <form action={validateBlockyDohEndpointsAction}>
            <input type="hidden" name="redirectTo" value="/admin/dns" />
            <Button variant="secondary" type="submit">
              Validate DoH Endpoints
            </Button>
          </form>
          <form action={runPendingSyncJobsAction}>
            <Button type="submit">Run pending DNS sync jobs</Button>
          </form>
          <form action={clearOldCategoryCacheAction}>
            <Button variant="secondary" type="submit">
              Clear old category cache
            </Button>
          </form>
          <form action={importBlockyLogsAction}>
            <Button variant="secondary" type="submit">
              Import Blocky Logs Now
            </Button>
          </form>
          <form action={cleanupPhoneFilterCategoryBlocklistsAction}>
            <Button variant="secondary" type="submit">
              Cleanup legacy category chunks
            </Button>
          </form>
        </div>
      </section>

      {query?.message ? (
        <div
          className={cn(
            "rounded-lg border px-4 py-3 text-sm",
            query.blockySync === "error" ||
              query.blockyValidate === "error" ||
              query.blockyRestart === "error" ||
              query.blockyDoh === "error"
              ? "border-rose-200 bg-rose-50 text-rose-700"
              : "border-emerald-200 bg-emerald-50 text-emerald-800",
          )}
        >
          {query.message}
        </div>
      ) : null}

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-7">
        <Card>
          <p className="text-sm text-slate-600">Blocked queries</p>
          <p className="mt-2 text-3xl font-semibold text-slate-950">
            {blocked.length}
          </p>
        </Card>
        <Card>
          <p className="text-sm text-slate-600">Allowed queries</p>
          <p className="mt-2 text-3xl font-semibold text-slate-950">
            {allowed.length}
          </p>
        </Card>
        <Card>
          <p className="text-sm text-slate-600">Top blocked</p>
          <p className="mt-2 font-semibold text-slate-950">
            {topBlocked[0]?.[0] ?? "None"}
          </p>
        </Card>
        <Card>
          <p className="text-sm text-slate-600">Top allowed</p>
          <p className="mt-2 font-semibold text-slate-950">
            {topAllowed[0]?.[0] ?? "None"}
          </p>
        </Card>
        <Card>
          <p className="text-sm text-slate-600">Website rules</p>
          <p className="mt-2 text-3xl font-semibold text-slate-950">
            {websiteRuleCount}
          </p>
        </Card>
        <Card>
          <p className="text-sm text-slate-600">App domains</p>
          <p className="mt-2 text-3xl font-semibold text-slate-950">
            {appDomainMappingCount}
          </p>
        </Card>
        <Card>
          <p className="text-sm text-slate-600">Queued jobs</p>
          <p className="mt-2 text-3xl font-semibold text-slate-950">
            {pendingJobCount}
          </p>
        </Card>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Blocky device health</CardTitle>
          <CardDescription>
            Repair and verify per-device Blocky configs from actual file,
            validation, service, DNS, and DoH state.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            action={rebuildSyncBlockyConfigAction}
            className="grid gap-3 rounded-lg border border-white/60 bg-white/55 p-4 md:grid-cols-[1fr_auto]"
          >
            <input type="hidden" name="redirectTo" value="/admin/dns" />
            <select
              name="deviceId"
              className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-950"
              required
            >
              <option value="">Select device</option>
              {blockyFleetHealth.map(({ device }) => (
                <option key={device.id} value={device.id}>
                  {device.deviceName} ({device.deviceCode})
                </option>
              ))}
            </select>
            <Button type="submit" variant="success">
              Rebuild Selected Device
            </Button>
          </form>

          <Table>
            <thead>
              <tr>
                <Th>Device</Th>
                <Th>Hostname</Th>
                <Th>Config path</Th>
                <Th>Config</Th>
                <Th>Valid</Th>
                <Th>Running</Th>
                <Th>DoH</Th>
                <Th>DNS port</Th>
                <Th>Wildcard</Th>
                <Th>Last rebuild</Th>
                <Th>Last sync</Th>
                <Th>Last validation</Th>
                <Th>Last DNS traffic</Th>
                <Th>Actions</Th>
              </tr>
            </thead>
            <tbody>
              {blockyFleetHealth.map(({ device, health }) => (
                <tr key={device.id}>
                  <Td>
                    <div className="font-medium text-slate-950">
                      {device.deviceName}
                    </div>
                    <div className="text-xs text-slate-500">
                      {device.deviceCode}
                    </div>
                  </Td>
                  <Td className="max-w-xs break-all">
                    {health.hostname ?? "Pending"}
                  </Td>
                  <Td className="max-w-xs break-all font-mono text-xs">
                    {health.configPath ?? "Pending"}
                  </Td>
                  <Td>{health.configExists ? "Yes" : "No"}</Td>
                  <Td>{health.configValid ? "Yes" : "No"}</Td>
                  <Td>{health.serviceRunning ? "Yes" : "No"}</Td>
                  <Td>{health.dohHealthy ? "Pass" : "Fail"}</Td>
                  <Td>{health.diagnosticDnsPort ?? "Pending"}</Td>
                  <Td>{health.wildcardBlocked ? "Blocked" : "Not blocked"}</Td>
                  <Td>
                    {device.blockyLastRebuiltAt
                      ? formatDate(device.blockyLastRebuiltAt)
                      : "Never"}
                  </Td>
                  <Td>
                    {device.blockyLastSyncedAt
                      ? formatDate(device.blockyLastSyncedAt)
                      : "Never"}
                  </Td>
                  <Td>
                    {device.blockyLastValidatedAt
                      ? formatDate(device.blockyLastValidatedAt)
                      : "Never"}
                  </Td>
                  <Td>
                    {device.dnsQueries[0]?.timestamp
                      ? formatDate(device.dnsQueries[0].timestamp)
                      : "None"}
                  </Td>
                  <Td>
                    <div className="flex flex-wrap gap-2">
                      <form action={rebuildSyncBlockyConfigAction}>
                        <input type="hidden" name="deviceId" value={device.id} />
                        <input type="hidden" name="redirectTo" value="/admin/dns" />
                        <Button size="sm" type="submit" variant="secondary">
                          Rebuild
                        </Button>
                      </form>
                      <form action={validateBlockyDohEndpointsAction}>
                        <input type="hidden" name="deviceId" value={device.id} />
                        <input type="hidden" name="redirectTo" value="/admin/dns" />
                        <Button size="sm" type="submit" variant="secondary">
                          DoH
                        </Button>
                      </form>
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {blockyFleetHealth.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">
              No active devices are configured.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Background sync jobs</CardTitle>
          <CardDescription>
            User setup submits quickly, then these jobs regenerate DNS provider
            config and apply protection.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <thead>
              <tr>
                <Th>Type</Th>
                <Th>Status</Th>
                <Th>Device</Th>
                <Th>Attempts</Th>
                <Th>Updated</Th>
                <Th>Error</Th>
              </tr>
            </thead>
            <tbody>
              {recentJobs.map((job) => (
                <tr key={job.id}>
                  <Td>{job.type}</Td>
                  <Td>{job.status}</Td>
                  <Td>{job.device?.deviceName ?? "None"}</Td>
                  <Td>{job.attempts}</Td>
                  <Td>{formatDate(job.updatedAt)}</Td>
                  <Td className="max-w-xs truncate">{job.error ?? "None"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {recentJobs.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">
              No background jobs have been created.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <section className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Top blocked domains</CardTitle>
            <CardDescription>Placeholder analytics from stored query rows.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {topBlocked.map(([domain, count]) => (
                <div
                  key={domain}
                  className="flex items-center justify-between rounded-lg bg-white/50 p-3"
                >
                  <span className="font-medium text-slate-950">{domain}</span>
                  <span className="text-sm text-slate-500">{count}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Top allowed domains</CardTitle>
            <CardDescription>Allowed query counts by domain.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {topAllowed.map(([domain, count]) => (
                <div
                  key={domain}
                  className="flex items-center justify-between rounded-lg bg-white/50 p-3"
                >
                  <span className="font-medium text-slate-950">{domain}</span>
                  <span className="text-sm text-slate-500">{count}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Query log</CardTitle>
          <CardDescription>
            DNS query data stored by PhoneFilter. Blocky log ingestion is coming soon.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <thead>
              <tr>
                <Th>Domain</Th>
                <Th>Device</Th>
                <Th>Client</Th>
                <Th>User</Th>
                <Th>Timestamp</Th>
                <Th>Result</Th>
                <Th>Reason</Th>
                <Th>Requestable</Th>
              </tr>
            </thead>
            <tbody>
              {queries.slice(0, 100).map((query) => (
                <tr key={query.id}>
                  <Td className="font-medium text-slate-950">{query.domain}</Td>
                  <Td>{query.device.deviceName}</Td>
                  <Td>{query.clientName ?? query.deviceCode ?? "Unknown"}</Td>
                  <Td>{query.device.owner.displayName}</Td>
                  <Td>{formatDate(query.timestamp)}</Td>
                  <Td>
                    <StatusBadge
                      status={query.status === DnsStatus.ALLOWED ? "ALLOWED" : "BLOCKED"}
                    />
                  </Td>
                  <Td>
                    <div>{query.blockReason}</div>
                    <div className="text-xs text-slate-500">
                      {query.reason ?? "Policy"}
                    </div>
                  </Td>
                  <Td>{query.isRequestable ? "Yes" : "No"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {queries.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">
              No DNS query rows have been stored.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>DNS policy changes</CardTitle>
          <CardDescription>
            DNS provider config writes created by PhoneFilter.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <thead>
              <tr>
                <Th>Domain</Th>
                <Th>Device</Th>
                <Th>Action</Th>
                <Th>Status</Th>
                <Th>Created</Th>
              </tr>
            </thead>
            <tbody>
              {dnsPolicyChanges.map((change) => (
                <tr key={change.id}>
                  <Td className="font-medium text-slate-950">{change.domain}</Td>
                  <Td>{change.device.deviceName}</Td>
                  <Td>{change.action}</Td>
                  <Td>{change.status}</Td>
                  <Td>{formatDate(change.createdAt)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {dnsPolicyChanges.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">
              No DNS policy changes have been created yet.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
