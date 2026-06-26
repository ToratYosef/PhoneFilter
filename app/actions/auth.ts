"use server";

import { redirect } from "next/navigation";
import { clearSession, getCurrentUser, setSession } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { requiredString } from "@/lib/utils";
import { Role } from "@/generated/prisma/client";

export async function loginAction(formData: FormData) {
  const identity = requiredString(formData.get("identity"), "Username or email");

  const user = await prisma.user.findFirst({
    where: {
      isActive: true,
      OR: [
        { username: identity },
        { email: identity.toLowerCase() },
      ],
    },
  });

  if (!user) {
    redirect("/login?error=invalid");
  }

  await setSession(user);
  await logAudit({
    actorId: user.id,
    action: "AUTH_LOGIN_PROTOTYPE",
    targetType: "USER",
    targetId: user.id,
  });

  redirect(user.role === "ADMIN" ? "/admin" : "/user");
}

export async function logoutAction() {
  const user = await getCurrentUser();

  if (user) {
    await logAudit({
      actorId: user.id,
      action: "AUTH_LOGOUT_PROTOTYPE",
      targetType: "USER",
      targetId: user.id,
    });
  }

  await clearSession();
  redirect("/login");
}

export async function bootstrapAdminAction(formData: FormData) {
  const userCount = await prisma.user.count();

  if (userCount > 0) {
    redirect("/login");
  }

  const user = await prisma.user.create({
    data: {
      displayName: requiredString(formData.get("displayName"), "Display name"),
      email: requiredString(formData.get("email"), "Email").toLowerCase(),
      isActive: true,
      role: Role.ADMIN,
      username: requiredString(formData.get("username"), "Username"),
    },
  });

  await setSession(user);
  await logAudit({
    actorId: user.id,
    action: "BOOTSTRAP_FIRST_ADMIN",
    targetId: user.id,
    targetType: "USER",
  });

  redirect("/admin");
}
