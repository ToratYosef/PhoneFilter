import { Check, X } from "lucide-react";
import {
  approveRequestAction,
  denyRequestAction,
} from "@/app/actions/admin";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { Table, Td, Th } from "@/components/ui/table";
import { StatusBadge } from "@/components/status-badge";
import { RequestStatus } from "@/generated/prisma/client";
import { displayTarget } from "@/lib/policy";
import { prisma } from "@/lib/prisma";
import { formatDate } from "@/lib/utils";

export default async function AdminRequestsPage() {
  const requests = await prisma.accessRequest.findMany({
    include: {
      user: true,
      device: true,
      app: true,
      website: true,
      decidedBy: true,
    },
    orderBy: [
      { status: "desc" },
      { createdAt: "desc" },
    ],
  });

  return (
    <div className="space-y-6">
      <section>
        <p className="text-sm font-medium text-slate-600">Admin</p>
        <h1 className="mt-1 text-3xl font-semibold text-slate-950">Requests</h1>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Approval queue</CardTitle>
          <CardDescription>
            Permanent app and website access requests from assigned devices.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <thead>
              <tr>
                <Th>User</Th>
                <Th>Device</Th>
                <Th>Item</Th>
                <Th>Type</Th>
                <Th>Reason</Th>
                <Th>Status</Th>
                <Th>Actions</Th>
              </tr>
            </thead>
            <tbody>
              {requests.map((request) => (
                <tr key={request.id}>
                  <Td>
                    <div className="font-medium text-slate-950">
                      {request.user.displayName}
                    </div>
                    <div className="text-xs text-slate-500">{request.user.email}</div>
                  </Td>
                  <Td>
                    <div>{request.device.deviceName}</div>
                    <div className="text-xs text-slate-500">
                      {request.device.deviceCode}
                    </div>
                  </Td>
                  <Td>{displayTarget(request)}</Td>
                  <Td>{request.type.replace("_REQUEST", "").toLowerCase()}</Td>
                  <Td className="max-w-[260px]">{request.reason}</Td>
                  <Td>
                    <StatusBadge status={request.status} />
                    <div className="mt-1 text-xs text-slate-500">
                      {formatDate(request.createdAt)}
                    </div>
                  </Td>
                  <Td>
                    {request.status === RequestStatus.PENDING ? (
                      <div className="grid min-w-[220px] gap-2">
                        <form action={approveRequestAction} className="flex gap-2">
                          <input type="hidden" name="requestId" value={request.id} />
                          <Input
                            name="adminNote"
                            placeholder="Admin note"
                            className="h-9"
                          />
                          <Button size="icon" variant="success" type="submit" title="Approve">
                            <Check className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </form>
                        <form action={denyRequestAction} className="flex gap-2">
                          <input type="hidden" name="requestId" value={request.id} />
                          <Input
                            name="adminNote"
                            placeholder="Reason"
                            className="h-9"
                          />
                          <Button
                            size="icon"
                            variant="destructive"
                            type="submit"
                            title="Deny"
                          >
                            <X className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </form>
                      </div>
                    ) : (
                      <div className="text-sm text-slate-500">
                        {request.decidedBy?.displayName ?? "System"}
                        <br />
                        {formatDate(request.decidedAt)}
                      </div>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {requests.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">
              No requests have been submitted.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
