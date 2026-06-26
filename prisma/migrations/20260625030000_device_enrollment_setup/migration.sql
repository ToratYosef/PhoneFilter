-- Track the pending device setup workflow and MicroMDM enrollment identity.
ALTER TABLE "Device" ADD COLUMN "mdmUdid" TEXT;
ALTER TABLE "Device" ADD COLUMN "setupStatus" TEXT NOT NULL DEFAULT 'NEEDS_ENROLLMENT_PROFILE';
ALTER TABLE "Device" ADD COLUMN "dnsPayloadStatus" TEXT NOT NULL DEFAULT 'QUEUED';
ALTER TABLE "Device" ADD COLUMN "webClipPayloadStatus" TEXT NOT NULL DEFAULT 'QUEUED';

-- Distinguish initial MDM enrollment profiles from legacy helper profiles.
ALTER TABLE "DeviceProfile" ADD COLUMN "profileType" TEXT NOT NULL DEFAULT 'DNS_WEBCLIP_HELPER';

CREATE UNIQUE INDEX "Device_mdmUdid_key" ON "Device"("mdmUdid");
CREATE INDEX "Device_setupStatus_idx" ON "Device"("setupStatus");
CREATE INDEX "DeviceProfile_deviceId_profileType_createdAt_idx" ON "DeviceProfile"("deviceId", "profileType", "createdAt");
