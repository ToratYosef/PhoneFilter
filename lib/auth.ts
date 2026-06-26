import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Role, type User } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

const USER_COOKIE = "phonefilter_user_id";
const ROLE_COOKIE = "phonefilter_role";
const SESSION_MAX_AGE = 60 * 60 * 24 * 14;

export async function getCurrentUser() {
  const cookieStore = await cookies();
  const userId = cookieStore.get(USER_COOKIE)?.value;

  if (!userId) {
    return null;
  }

  return prisma.user.findFirst({
    where: {
      id: userId,
      isActive: true,
    },
  });
}

export async function setSession(user: Pick<User, "id" | "role">) {
  const cookieStore = await cookies();
  const secure = process.env.NODE_ENV === "production";

  cookieStore.set(USER_COOKIE, user.id, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });

  cookieStore.set(ROLE_COOKIE, user.role, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export async function clearSession() {
  const cookieStore = await cookies();
  cookieStore.delete(USER_COOKIE);
  cookieStore.delete(ROLE_COOKIE);
}

export async function requireUser() {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }

  return user;
}

export async function requireRole(role: Role) {
  const user = await requireUser();

  if (user.role !== role) {
    redirect(user.role === Role.ADMIN ? "/admin" : "/user");
  }

  return user;
}
