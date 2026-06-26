import Link from "next/link";
import { AlertTriangle, CheckCircle2, ShieldX } from "lucide-react";
import { requestBlockedPageAccess } from "@/app/actions/blocked";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { classifyBlockedDomain } from "@/lib/dns/classify-domain";
import { normalizeDomain } from "@/lib/utils";

export const dynamic = "force-dynamic";

export default async function BlockedPage({
  searchParams,
}: {
  searchParams?: Promise<{
    client?: string;
    deviceCode?: string;
    domain?: string;
    error?: string;
    reason?: string;
    sent?: string;
  }>;
}) {
  const params = await searchParams;
  const domain = normalizeDomain(params?.domain ?? "");
  const reason = params?.reason ?? "";
  const classification = domain
    ? classifyBlockedDomain(domain, reason)
    : null;
  const sent = params?.sent === "1";
  const error = params?.error;
  const requestable = Boolean(classification?.isRequestable);

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <section className="w-full max-w-xl">
        <div className="mb-6 flex items-center justify-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-slate-950 text-white shadow-soft">
            <ShieldX className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold text-slate-950">PhoneFilter</h1>
            <p className="text-sm text-slate-600">Website policy block</p>
          </div>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{domain || "Website"} is blocked</CardTitle>
            <CardDescription>
              This website is blocked by your device policy.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="rounded-lg bg-white/55 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className="border border-slate-200 bg-white/80 text-slate-700">
                  {classification?.blockReason ?? "UNKNOWN"}
                </Badge>
                {params?.deviceCode ? (
                  <Badge className="border border-sky-200 bg-sky-50 text-sky-700">
                    {params.deviceCode}
                  </Badge>
                ) : null}
                {params?.client ? (
                  <Badge className="border border-violet-200 bg-violet-50 text-violet-700">
                    {params.client}
                  </Badge>
                ) : null}
              </div>

              <p className="mt-4 text-sm text-slate-700">
                If you believe you should have access, send a permanent access
                request to your administrator.
              </p>
            </div>

            {sent ? (
              <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-emerald-800">
                <CheckCircle2 className="mt-0.5 h-5 w-5" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Request sent to admin</p>
                  <p className="text-sm">You can track the decision in PhoneFilter.</p>
                </div>
              </div>
            ) : null}

            {error === "device" ? (
              <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-800">
                <AlertTriangle className="mt-0.5 h-5 w-5" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Device not recognized</p>
                  <p className="text-sm">
                    Open the PhoneFilter portal from your assigned device and
                    request the domain there.
                  </p>
                </div>
              </div>
            ) : null}

            {error === "not_requestable" || (!requestable && domain) ? (
              <div className="flex items-start gap-3 rounded-lg border border-slate-200 bg-white/62 p-4 text-slate-700">
                <AlertTriangle className="mt-0.5 h-5 w-5" aria-hidden="true" />
                <div>
                  <p className="font-semibold">This block is not requestable</p>
                  <p className="text-sm">
                    PhoneFilter does not create requests for ads, trackers,
                    telemetry, CDN, malware, or phishing blocks.
                  </p>
                </div>
              </div>
            ) : null}

            {!sent && requestable ? (
              <form action={requestBlockedPageAccess} className="space-y-4">
                <input type="hidden" name="domain" value={domain} />
                <input type="hidden" name="deviceCode" value={params?.deviceCode ?? ""} />
                <input type="hidden" name="client" value={params?.client ?? ""} />
                <input type="hidden" name="reason" value={reason} />
                <Button className="w-full" type="submit">
                  Request Access
                </Button>
              </form>
            ) : null}

            <Link
              href="/user"
              className="inline-flex text-sm font-medium text-slate-700 hover:text-slate-950"
            >
              Open PhoneFilter portal
            </Link>
          </CardContent>
        </Card>
      </section>
    </main>
  );
}
