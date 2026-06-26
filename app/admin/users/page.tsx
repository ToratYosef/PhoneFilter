import Link from "next/link";
import { Mail, Plus, Smartphone, UserRound } from "lucide-react";
import { createUserAction, setUserActiveAction } from "@/app/actions/admin";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/form";
import { Badge } from "@/components/ui/badge";
import { Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { cn } from "@/lib/utils";

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; role?: string; active?: string }>;
}) {
  const params = await searchParams;
  const q = params?.q?.trim();
  const role = params?.role;
  const active = params?.active;

  const users = await prisma.user.findMany({
    where: {
      ...(q
        ? {
            OR: [
              { username: { contains: q } },
              { displayName: { contains: q } },
              { email: { contains: q } },
            ],
          }
        : {}),
      ...(role === Role.ADMIN || role === Role.USER ? { role } : {}),
      ...(active === "true"
        ? { isActive: true }
        : active === "false"
          ? { isActive: false }
          : {}),
    },
    include: {
      _count: {
        select: { devices: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return (
    <div className="space-y-6">
      <section className="glass-shell rounded-lg p-5">
        <p className="text-sm font-medium text-slate-600">Device-first workflow</p>
        <h1 className="mt-1 text-3xl font-semibold text-slate-950">Users</h1>
        <p className="mt-2 max-w-2xl text-sm text-slate-600">
          Select a user, then select a device. Apps, websites, categories, DNS logs,
          profiles, and settings are managed only from the device detail screen.
        </p>
      </section>

      <section className="grid gap-4 lg:grid-cols-[360px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Create user</CardTitle>
            <CardDescription>Add the owner before enrolling devices.</CardDescription>
          </CardHeader>
          <CardContent>
            <form action={createUserAction} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="displayName">Display name</Label>
                <Input id="displayName" name="displayName" required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="username">Username</Label>
                <Input id="username" name="username" required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input id="email" name="email" type="email" required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="role">Role</Label>
                <Select id="role" name="role" defaultValue={Role.USER}>
                  <option value={Role.USER}>User</option>
                  <option value={Role.ADMIN}>Admin</option>
                </Select>
              </div>
              <Button className="w-full" type="submit">
                Create user
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>User directory</CardTitle>
            <CardDescription>Open a user to choose one of their devices.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="grid gap-3 md:grid-cols-[1fr_150px_150px_auto]">
              <Input name="q" placeholder="Search users" defaultValue={q ?? ""} />
              <Select name="role" defaultValue={role ?? "all"}>
                <option value="all">All roles</option>
                <option value={Role.USER}>Users</option>
                <option value={Role.ADMIN}>Admins</option>
              </Select>
              <Select name="active" defaultValue={active ?? "all"}>
                <option value="all">All status</option>
                <option value="true">Active</option>
                <option value="false">Disabled</option>
              </Select>
              <Button variant="secondary" type="submit">
                Filter
              </Button>
            </form>

            <div className="grid gap-3">
              {users.map((user) => (
                <div
                  key={user.id}
                  className="rounded-lg border border-white/60 bg-white/55 p-4 shadow-sm transition hover:bg-white/75"
                >
                  <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
                    <Link href={`/admin/users/${user.id}`} className="min-w-0 flex-1">
                      <div className="flex items-start gap-3">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-slate-950 text-white">
                          <UserRound className="h-5 w-5" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-base font-semibold text-slate-950">
                              {user.displayName}
                            </h2>
                            <Badge className="border border-slate-200 bg-white/70 text-slate-700">
                              {user.role}
                            </Badge>
                            {!user.isActive ? (
                              <Badge className="border border-rose-200 bg-rose-50 text-rose-700">
                                Disabled
                              </Badge>
                            ) : null}
                          </div>
                          <div className="mt-2 flex flex-wrap gap-3 text-sm text-slate-600">
                            <span className="inline-flex items-center gap-1.5">
                              <Mail className="h-4 w-4" aria-hidden="true" />
                              {user.email}
                            </span>
                            <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                              <Smartphone className="h-4 w-4" aria-hidden="true" />
                              {user._count.devices} device
                              {user._count.devices === 1 ? "" : "s"}
                            </span>
                          </div>
                        </div>
                      </div>
                    </Link>

                    <div className="flex flex-wrap gap-2">
                      <Link
                        href={`/admin/devices?ownerUserId=${user.id}&addDevice=1`}
                        className={cn(buttonVariants({ variant: "default", size: "sm" }))}
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        Add Device
                      </Link>
                      <Link
                        href={`/admin/users/${user.id}`}
                        className={cn(buttonVariants({ variant: "secondary", size: "sm" }))}
                      >
                        View User
                      </Link>
                      <form action={setUserActiveAction}>
                        <input type="hidden" name="userId" value={user.id} />
                        <input
                          type="hidden"
                          name="isActive"
                          value={String(!user.isActive)}
                        />
                        <Button
                          variant={user.isActive ? "destructive" : "success"}
                          size="sm"
                          type="submit"
                        >
                          {user.isActive ? "Disable" : "Enable"}
                        </Button>
                      </form>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {users.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-500">
                No users matched your filters.
              </p>
            ) : null}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
