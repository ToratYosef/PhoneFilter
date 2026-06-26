import { NextResponse } from "next/server";
import { recordMicroMdmWebhookEvent } from "@/lib/mdm/micromdm-provider";

function configuredWebhookSecret() {
  return process.env.MICROMDM_WEBHOOK_SECRET?.trim() ?? "";
}

function requestSecret(request: Request) {
  const url = new URL(request.url);

  return (
    request.headers.get("x-micromdm-webhook-secret")?.trim() ??
    url.searchParams.get("secret")?.trim() ??
    ""
  );
}

export async function POST(request: Request) {
  const secret = configuredWebhookSecret();

  if (secret && requestSecret(request) !== secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const event = await request.json().catch(() => null);

  if (!event) {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const result = await recordMicroMdmWebhookEvent(event);

  return NextResponse.json({ ok: true, result });
}
