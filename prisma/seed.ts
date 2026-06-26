import "dotenv/config";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient, Role } from "../generated/prisma/client";

const adapter = new PrismaBetterSqlite3({
  url: process.env.DATABASE_URL ?? "file:./dev.db",
});
const prisma = new PrismaClient({ adapter });

async function main() {
  const email = process.env.PHONEFILTER_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const username = process.env.PHONEFILTER_BOOTSTRAP_ADMIN_USERNAME?.trim();
  const displayName =
    process.env.PHONEFILTER_BOOTSTRAP_ADMIN_NAME?.trim() ?? "PhoneFilter Admin";

  if (!email || !username) {
    console.log(
      "No demo data seeded. Set PHONEFILTER_BOOTSTRAP_ADMIN_EMAIL and PHONEFILTER_BOOTSTRAP_ADMIN_USERNAME to seed a real first admin.",
    );
    return;
  }

  const existingUsers = await prisma.user.count();

  if (existingUsers > 0) {
    console.log("Users already exist; bootstrap admin seed skipped.");
    return;
  }

  await prisma.user.create({
    data: {
      displayName,
      email,
      isActive: true,
      role: Role.ADMIN,
      username,
    },
  });

  console.log(`Created bootstrap admin ${email}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
