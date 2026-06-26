-- Track first-open Web Clip setup completion per device.
ALTER TABLE "Device" ADD COLUMN "userSetupCompleted" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Device" ADD COLUMN "userSetupCompletedAt" DATETIME;
