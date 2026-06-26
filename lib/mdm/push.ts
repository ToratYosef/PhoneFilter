import { readFile } from "node:fs/promises";
import { connect } from "node:http2";
import type { Device } from "@/generated/prisma/client";

export type MdmPushResult =
  | { ok: true; sentAt: Date }
  | { error: string; ok: false };

function apnsHost() {
  return process.env.MDM_APNS_ENV === "production"
    ? "https://api.push.apple.com"
    : "https://api.sandbox.push.apple.com";
}

function configuredTopic(device: Pick<Device, "mdmTopic">) {
  return device.mdmTopic?.trim() || process.env.MDM_APNS_TOPIC?.trim() || "";
}

export async function sendMdmPush(
  device: Pick<Device, "deviceToken" | "mdmTopic" | "pushMagic">,
): Promise<MdmPushResult> {
  const certPath = process.env.MDM_APNS_CERT_PATH?.trim();
  const keyPath = process.env.MDM_APNS_KEY_PATH?.trim();
  const topic = configuredTopic(device);
  const token = device.deviceToken?.trim();

  if (!certPath || !keyPath || !topic) {
    return { ok: false, error: "MDM APNs certificate, key, or topic is not configured." };
  }

  if (!token || !device.pushMagic) {
    return { ok: false, error: "Device token or push magic is missing." };
  }

  try {
    const [cert, key] = await Promise.all([readFile(certPath), readFile(keyPath)]);
    const client = connect(apnsHost(), { cert, key });

    return await new Promise<MdmPushResult>((resolve) => {
      const request = client.request({
        ":method": "POST",
        ":path": `/3/device/${token}`,
        "apns-push-type": "mdm",
        "apns-topic": topic,
      });
      let body = "";

      request.setEncoding("utf8");
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("response", (headers) => {
        const status = Number(headers[":status"] ?? 0);

        request.on("end", () => {
          client.close();
          if (status >= 200 && status < 300) {
            resolve({ ok: true, sentAt: new Date() });
            return;
          }

          resolve({
            ok: false,
            error: body || `APNs returned HTTP ${status}.`,
          });
        });
      });
      request.on("error", (error) => {
        client.close();
        resolve({ ok: false, error: error.message });
      });
      request.end(JSON.stringify({ mdm: device.pushMagic }));
    });
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
