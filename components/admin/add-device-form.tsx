"use client";

import type { FormEvent } from "react";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Download,
  Loader2,
  RotateCcw,
  XCircle,
} from "lucide-react";
import {
  checkDeviceEnrollmentFlowAction,
  createDeviceEnrollmentFlowAction,
} from "@/app/actions/admin";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/form";

type DeviceType = "iPhone" | "iPad" | "Mac";

type UserOption = {
  displayName: string;
  id: string;
};

type CreatedDevice = {
  deviceCode: string;
  deviceName: string;
  id: string;
  ownerName: string;
  platform: string;
};

type SetupState =
  | "created"
  | "checking"
  | "failed"
  | "profile-error"
  | "success";

const platformByDeviceType: Record<DeviceType, string> = {
  iPad: "iPadOS",
  iPhone: "iOS",
  Mac: "macOS",
};

function slugPart(value: string) {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "device"
  );
}

function possessiveName(name: string) {
  return name.endsWith("s") ? `${name}'` : `${name}'s`;
}

function nextDeviceCode(input: {
  deviceType: DeviceType;
  existingCodes: string[];
  ownerName: string;
}) {
  const base = `${slugPart(input.ownerName)}-${slugPart(input.deviceType)}`;
  const taken = new Set(input.existingCodes.map((code) => code.toLowerCase()));

  for (let index = 1; index < 1000; index += 1) {
    const candidate = `${base}-${String(index).padStart(3, "0")}`;

    if (!taken.has(candidate)) {
      return candidate;
    }
  }

  return `${base}-${Date.now()}`;
}

function triggerProfileDownload(url: string, filename: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function AddDeviceForm({
  existingCodes,
  ownerUserId,
  users,
}: {
  existingCodes: string[];
  ownerUserId?: string;
  users: UserOption[];
}) {
  const router = useRouter();
  const initialOwnerId =
    ownerUserId && users.some((user) => user.id === ownerUserId)
      ? ownerUserId
      : (users[0]?.id ?? "");
  const [selectedOwnerId, setSelectedOwnerId] = useState(initialOwnerId);
  const [deviceType, setDeviceType] = useState<DeviceType | "">("");
  const [customDeviceName, setCustomDeviceName] = useState("");
  const [deviceNameTouched, setDeviceNameTouched] = useState(false);
  const [localCodes, setLocalCodes] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdDevice, setCreatedDevice] = useState<CreatedDevice | null>(null);
  const [download, setDownload] = useState<{
    filename: string;
    url: string;
  } | null>(null);
  const [setupState, setSetupState] = useState<SetupState>("created");
  const [setupMessage, setSetupMessage] = useState<string | null>(null);

  const allExistingCodes = useMemo(
    () => [...existingCodes, ...localCodes],
    [existingCodes, localCodes],
  );
  const owner = users.find((user) => user.id === selectedOwnerId) ?? users[0];
  const ownerName = owner?.displayName ?? "Device";
  const defaultDeviceName = deviceType
    ? `${possessiveName(ownerName)} ${deviceType}`
    : "";
  const deviceName = deviceNameTouched ? customDeviceName : defaultDeviceName;
  const generated = useMemo(() => {
    if (!deviceType || !owner) {
      return null;
    }

    const deviceCode = nextDeviceCode({
      deviceType,
      existingCodes: allExistingCodes,
      ownerName,
    });

    return {
      blockyClientName: deviceCode,
      deviceCode,
      platform: platformByDeviceType[deviceType],
      serialNumber: `PF-${deviceCode}-SERIAL`,
      udid: `PF-${deviceCode}-UDID`,
    };
  }, [deviceType, allExistingCodes, owner, ownerName]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const formData = new FormData(event.currentTarget);
      const result = await createDeviceEnrollmentFlowAction(formData);

      if (!result.ok || !result.device) {
        setSubmitError(result.error ?? "Device could not be created.");
        return;
      }

      setCreatedDevice(result.device);
      setDownload({
        filename: result.downloadFilename,
        url: result.downloadUrl,
      });
      setSetupMessage(
        result.profileReady
          ? "The MDM enrollment profile download should start automatically."
          : (result.error ?? "The device was created, but the profile is not ready."),
      );
      setSetupState(result.profileReady ? "created" : "profile-error");
      setLocalCodes((codes) => [...codes, result.device.deviceCode]);
      setDeviceType("");
      setCustomDeviceName("");
      setDeviceNameTouched(false);
      router.refresh();

      if (result.profileReady) {
        window.setTimeout(() => {
          triggerProfileDownload(result.downloadUrl, result.downloadFilename);
        }, 120);
      }
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : "Device could not be created.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function checkEnrollment() {
    if (!createdDevice) {
      return;
    }

    const formData = new FormData();
    formData.set("deviceId", createdDevice.id);
    setSetupState("checking");
    setSetupMessage("Checking MicroMDM for this device...");

    const result = await checkDeviceEnrollmentFlowAction(formData);
    router.refresh();

    if (result.ok && result.status === "success") {
      setSetupState("success");
      setSetupMessage(result.message);
      return;
    }

    setSetupState("failed");
    setSetupMessage(
      result.message ||
        "PhoneFilter could not confirm enrollment yet. Install the profile, then try again.",
    );
  }

  function downloadAgain() {
    if (download) {
      triggerProfileDownload(download.url, download.filename);
    }
  }

  const modalOpen = Boolean(createdDevice);

  return (
    <>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="ownerUserId">Owner</Label>
          <Select
            id="ownerUserId"
            name="ownerUserId"
            value={selectedOwnerId}
            onChange={(event) => {
              setSelectedOwnerId(event.target.value);
              if (!deviceNameTouched) {
                setCustomDeviceName("");
              }
            }}
            required
          >
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.displayName}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="deviceType">Device type</Label>
          <Select
            id="deviceType"
            name="deviceType"
            value={deviceType}
            onChange={(event) => {
              setDeviceType(event.target.value as DeviceType | "");
              if (!deviceNameTouched) {
                setCustomDeviceName("");
              }
            }}
            required
          >
            <option value="">Select device type</option>
            <option value="iPhone">iPhone</option>
            <option value="iPad">iPad</option>
            <option value="Mac">Mac</option>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="deviceName">Device name</Label>
          <Input
            id="deviceName"
            name="deviceName"
            value={deviceName}
            onChange={(event) => {
              setDeviceNameTouched(true);
              setCustomDeviceName(event.target.value);
            }}
            required
          />
        </div>

        {generated ? (
          <div className="space-y-3 rounded-lg border border-white/60 bg-white/55 p-4 text-sm text-slate-700">
            <div>
              <p className="text-xs font-semibold uppercase text-slate-500">
                Platform
              </p>
              <p className="font-medium text-slate-950">{generated.platform}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase text-slate-500">
                Device Code
              </p>
              <p className="font-medium text-slate-950">
                {generated.deviceCode}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Device Code is the stable PhoneFilter identifier for this device.
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase text-slate-500">
                Serial and UDID placeholders
              </p>
              <p className="break-all text-xs text-slate-600">
                {generated.serialNumber}
              </p>
              <p className="break-all text-xs text-slate-600">
                {generated.udid}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase text-slate-500">
                Blocky DNS identity
              </p>
              <p className="font-medium text-slate-950">
                {generated.blockyClientName}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                PhoneFilter will create a device-specific DNS hostname and Blocky
                instance for this device.
              </p>
            </div>
          </div>
        ) : null}

        <p className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-700">
          PhoneFilter creates the MDM enrollment profile, a device-specific DNS
          hostname, and a per-device Blocky config. No iPhone IP address is needed.
        </p>

        {submitError ? (
          <p className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {submitError}
          </p>
        ) : null}

        <Button
          className="h-11 w-full"
          type="submit"
          disabled={!users.length || isSubmitting}
        >
          {isSubmitting ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : null}
          {isSubmitting ? "Adding Device..." : "Add Device"}
        </Button>
      </form>

      {modalOpen && createdDevice ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur"
          role="dialog"
          aria-modal="true"
          aria-labelledby="device-setup-title"
        >
          <div className="w-full max-w-lg rounded-2xl border border-white/60 bg-white/90 p-5 shadow-2xl">
            <div className="mb-4 flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-slate-500">
                  Device setup
                </p>
                <h2
                  id="device-setup-title"
                  className="mt-1 text-2xl font-semibold text-slate-950"
                >
                  Install the MDM profile
                </h2>
              </div>
              {setupState === "checking" ? (
                <Loader2
                  className="mt-1 h-6 w-6 animate-spin text-slate-500"
                  aria-hidden="true"
                />
              ) : setupState === "success" ? (
                <CheckCircle2
                  className="mt-1 h-6 w-6 text-emerald-600"
                  aria-hidden="true"
                />
              ) : setupState === "failed" || setupState === "profile-error" ? (
                <XCircle
                  className="mt-1 h-6 w-6 text-rose-600"
                  aria-hidden="true"
                />
              ) : (
                <Download
                  className="mt-1 h-6 w-6 text-slate-600"
                  aria-hidden="true"
                />
              )}
            </div>

            <div className="space-y-3 rounded-xl border border-slate-200 bg-white/75 p-4 text-sm">
              <div>
                <p className="text-xs font-semibold uppercase text-slate-500">
                  Device
                </p>
                <p className="font-semibold text-slate-950">
                  {createdDevice.deviceName}
                </p>
                <p className="break-all text-slate-500">
                  {createdDevice.deviceCode}
                </p>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase text-slate-500">
                  Owner
                </p>
                <p className="font-medium text-slate-900">
                  {createdDevice.ownerName}
                </p>
              </div>
            </div>

            {setupState === "created" ? (
              <div className="mt-4 space-y-4">
                <p className="text-sm text-slate-600">
                  {setupMessage} Install it on the device, then come back here and
                  confirm.
                </p>
                <ol className="space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-800">
                  <li>1. Open the downloaded profile on the device.</li>
                  <li>2. Go to Settings and install the PhoneFilter MDM profile.</li>
                  <li>3. Return here and tap the button below.</li>
                </ol>
              </div>
            ) : null}

            {setupState === "checking" ? (
              <div className="mt-4 rounded-xl border border-slate-200 bg-white/75 p-4 text-sm text-slate-600">
                Checking MicroMDM for enrollment. This can take a few seconds
                after the profile is installed.
              </div>
            ) : null}

            {setupState === "failed" ? (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                {setupMessage ??
                  "PhoneFilter did not see this device enrolled yet. Install the profile, then try again."}
              </div>
            ) : null}

            {setupState === "profile-error" ? (
              <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
                {setupMessage ??
                  "PhoneFilter created the device, but could not generate the MDM profile."}
              </div>
            ) : null}

            {setupState === "success" ? (
              <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
                {setupMessage ??
                  "Device enrollment is complete. PhoneFilter queued DNS and Web Clip payloads."}
              </div>
            ) : null}

            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              {setupState === "created" || setupState === "failed" ? (
                <>
                  <Button
                    className="h-11"
                    type="button"
                    variant="secondary"
                    onClick={downloadAgain}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    Download Again
                  </Button>
                  <Button className="h-11" type="button" onClick={checkEnrollment}>
                    {setupState === "failed" ? (
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    ) : null}
                    {setupState === "failed" ? "Try Again" : "I\u0027ve installed MDM"}
                  </Button>
                </>
              ) : null}

              {setupState === "checking" ? (
                <Button className="h-11 sm:col-span-2" type="button" disabled>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Checking...
                </Button>
              ) : null}

              {setupState === "profile-error" ? (
                <a
                  className="inline-flex h-11 items-center justify-center rounded-md bg-slate-950 px-4 py-2 text-sm font-medium text-white shadow-soft transition hover:bg-slate-800 sm:col-span-2"
                  href={`/admin/devices/${createdDevice.id}?tab=profile`}
                >
                  Open Enrollment Page
                </a>
              ) : null}

              {setupState === "success" ? (
                <a
                  className="inline-flex h-11 items-center justify-center rounded-md bg-slate-950 px-4 py-2 text-sm font-medium text-white shadow-soft transition hover:bg-slate-800 sm:col-span-2"
                  href={`/admin/devices/${createdDevice.id}`}
                >
                  Continue
                </a>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
