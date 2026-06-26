import "dotenv/config";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client";

const adapter = new PrismaBetterSqlite3({
  url: process.env.DATABASE_URL ?? "file:./dev.db",
});
const prisma = new PrismaClient({ adapter });

async function main() {
  await prisma.$transaction([
    prisma.auditLog.deleteMany(),
    prisma.policyChange.deleteMany(),
    prisma.dnsPolicyChange.deleteMany(),
    prisma.dnsQuery.deleteMany(),
    prisma.accessRequest.deleteMany(),
    prisma.deviceProfile.deleteMany(),
    prisma.deviceCategoryPolicy.deleteMany(),
    prisma.categoryDomainCache.deleteMany(),
    prisma.categoryBlocklistSource.deleteMany(),
    prisma.websitePolicyRule.deleteMany(),
    prisma.deviceAppPolicy.deleteMany(),
    prisma.deviceWebsitePolicy.deleteMany(),
    prisma.appDomainMapping.deleteMany(),
    prisma.device.deleteMany(),
    prisma.app.deleteMany(),
    prisma.website.deleteMany(),
    prisma.filterCategory.deleteMany(),
    prisma.user.deleteMany(),
  ]);

  console.log("Deleted all PhoneFilter data. Use /login to create the first real admin.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
