import { Role } from "@/generated/prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { createMdmEnrollmentProfileRecord } from "@/lib/profile/device-profile-service";

function relativeRedirect(path: string, status = 303) {
  return new Response(null, {
    headers: { Location: path },
    status,
  });
}

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await getCurrentUser();
  const { id } = await params;

  if (!admin || admin.role !== Role.ADMIN) {
    return relativeRedirect("/login");
  }

  try {
    await createMdmEnrollmentProfileRecord({
      actorId: admin.id,
      deviceId: id,
    });
  } catch (error) {
    const query = new URLSearchParams({
      profile: "error",
      profileError: error instanceof Error ? error.message : String(error),
      tab: "profile",
    });

    return relativeRedirect(`/admin/devices/${id}?${query.toString()}`);
  }

  return relativeRedirect(`/admin/devices/${id}?tab=profile&enrollment=created`);
}
