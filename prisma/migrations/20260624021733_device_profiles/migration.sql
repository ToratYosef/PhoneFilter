-- CreateTable
CREATE TABLE "DeviceProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deviceId" TEXT NOT NULL,
    "profileName" TEXT NOT NULL,
    "profileIdentifier" TEXT NOT NULL,
    "profileXml" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "downloadedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "DeviceProfile_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "DeviceProfile_deviceId_createdAt_idx" ON "DeviceProfile"("deviceId", "createdAt");

-- CreateIndex
CREATE INDEX "DeviceProfile_profileIdentifier_idx" ON "DeviceProfile"("profileIdentifier");
