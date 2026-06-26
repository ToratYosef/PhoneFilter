import {
  DeviceSetupStatus,
  PolicyChangeStatus,
  type Device,
} from "@/generated/prisma/client";

type SetupDeviceInput = Pick<
  Device,
  "mdmEnrolled" | "mdmUdid" | "setupStatus" | "udid"
>;

type CandidateInput = {
  serialNumber?: string | null;
  udid?: string | null;
};

export function shouldPreserveCompletedSetup(device: SetupDeviceInput) {
  return (
    device.setupStatus === DeviceSetupStatus.COMPLETE ||
    Boolean(device.mdmEnrolled && (device.mdmUdid || device.udid))
  );
}

export function isDeviceEnrollmentLinked(device: SetupDeviceInput) {
  return Boolean(device.mdmEnrolled && (device.mdmUdid || device.udid));
}

export function isDerivedSetupComplete(
  device: SetupDeviceInput,
  options: {
    dnsTrafficObserved?: boolean;
    providerClientReady?: boolean;
  } = {},
) {
  if (device.setupStatus === DeviceSetupStatus.COMPLETE && options.dnsTrafficObserved) {
    return true;
  }

  return Boolean(
    isDeviceEnrollmentLinked(device) &&
      options.providerClientReady &&
      options.dnsTrafficObserved,
  );
}

export function setupStatusLabel(
  device: SetupDeviceInput,
  options: {
    dnsTrafficObserved?: boolean;
    providerClientReady?: boolean;
  } = {},
) {
  if (isDerivedSetupComplete(device, options)) {
    return "Complete";
  }

  if (
    device.setupStatus === DeviceSetupStatus.COMPLETE &&
    !options.dnsTrafficObserved
  ) {
    return "Awaiting DNS traffic";
  }

  if (
    !options.providerClientReady &&
    ([
      DeviceSetupStatus.ENROLLED,
      DeviceSetupStatus.MANAGED_PROFILES_PUSHED,
      DeviceSetupStatus.COMPLETE,
    ] as DeviceSetupStatus[]).includes(device.setupStatus)
  ) {
    return "DNS config required";
  }

  switch (device.setupStatus) {
    case DeviceSetupStatus.NEEDS_ENROLLMENT_PROFILE:
      return "Needs enrollment profile";
    case DeviceSetupStatus.PROFILE_DOWNLOADED:
      return "Profile downloaded";
    case DeviceSetupStatus.WAITING_FOR_ENROLLMENT:
      return "Waiting for enrollment";
    case DeviceSetupStatus.ENROLLED:
      return "Enrolled";
    case DeviceSetupStatus.MANAGED_PROFILES_PUSHED:
      return "Managed profiles pushed";
    case DeviceSetupStatus.ERROR:
      return "Needs attention";
    case DeviceSetupStatus.COMPLETE:
      return "Complete";
    default:
      return "Unknown";
  }
}

export function payloadStatusLabel(status?: PolicyChangeStatus | null) {
  switch (status) {
    case PolicyChangeStatus.QUEUED:
      return "Queued";
    case PolicyChangeStatus.SENT:
    case PolicyChangeStatus.MOCK_SENT:
      return "Sent";
    case PolicyChangeStatus.INSTALLED:
      return "Installed";
    case PolicyChangeStatus.FAILED:
      return "Failed";
    default:
      return "Not queued";
  }
}

export function candidateMatchesDevice(
  device: Pick<Device, "mdmUdid" | "serialNumber" | "udid">,
  candidate: CandidateInput,
) {
  const expected = [device.mdmUdid, device.udid, device.serialNumber]
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => value.toLowerCase());
  const candidateValues = [candidate.udid, candidate.serialNumber]
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => value.toLowerCase());

  return expected.some((value) => candidateValues.includes(value));
}
