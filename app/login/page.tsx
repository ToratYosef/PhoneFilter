import { redirect } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { bootstrapAdminAction, loginAction } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input, Label } from "@/components/ui/form";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ error?: string }>;
}) {
  const user = await getCurrentUser();

  if (user) {
    redirect(user.role === "ADMIN" ? "/admin" : "/user");
  }

  const params = await searchParams;
  const error = params?.error === "invalid";
  const userCount = await prisma.user.count();
  const needsBootstrap = userCount === 0;

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <section className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-slate-950 text-white shadow-soft">
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold text-slate-950">PhoneFilter</h1>
            <p className="text-sm text-slate-600">Device approval platform</p>
          </div>
        </div>

        {needsBootstrap ? (
          <Card>
            <CardHeader>
              <CardTitle>Create first admin</CardTitle>
              <CardDescription>
                No users exist yet. Create your real admin account to begin.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form action={bootstrapAdminAction} className="space-y-4">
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
                <Button className="w-full" type="submit">
                  Create admin
                </Button>
              </form>
            </CardContent>
          </Card>
        ) : (
          <Card>
          <CardHeader>
            <CardTitle>Sign in</CardTitle>
            <CardDescription>Use a prototype account username or email.</CardDescription>
          </CardHeader>
          <CardContent>
            <form action={loginAction} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="identity">Username or email</Label>
                <Input
                  id="identity"
                  name="identity"
                  placeholder="name@example.com"
                  autoComplete="username"
                  required
                />
              </div>

              {error ? (
                <p className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                  No active prototype account matched that login.
                </p>
              ) : null}

              <Button className="w-full" type="submit">
                Continue
              </Button>
            </form>
          </CardContent>
          </Card>
        )}
      </section>
    </main>
  );
}
