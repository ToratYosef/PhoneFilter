import { PolicyChangeStatus, type Device } from "@/generated/prisma/client";

type DeviceDisplayInput = Pick<Device, "deviceName" | "deviceCode" | "platform">;

export function deviceTypeLabel(device: DeviceDisplayInput) {
  const text = `${device.deviceName} ${device.deviceCode} ${device.platform}`.toLowerCase();

  if (text.includes("ipad") || device.platform.toLowerCase().includes("ipados")) {
    return "iPad";
  }

  if (text.includes("mac") || device.platform.toLowerCase().includes("macos")) {
    return "Mac";
  }

  if (text.includes("iphone") || device.platform.toLowerCase().includes("ios")) {
    return "iPhone";
  }

  return "Apple device";
}

export function syncStatusLabel(status?: PolicyChangeStatus | null) {
  if (status === PolicyChangeStatus.SENT || status === PolicyChangeStatus.MOCK_SENT) {
    return "Synced";
  }

  if (status === PolicyChangeStatus.FAILED) {
    return "Failed";
  }

  if (status === PolicyChangeStatus.QUEUED) {
    return "Queued";
  }

  return "Not synced";
}
