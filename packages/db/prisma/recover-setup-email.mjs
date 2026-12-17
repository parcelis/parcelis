import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { recoverPendingSetupEmail } from "../src/installation.ts";

const [currentEmail, replacementEmail] = process.argv.slice(2);
const databaseUrl = process.env.DATABASE_URL;
if (process.argv.length !== 4 || !databaseUrl) {
  console.error("Set DATABASE_URL and pass the current email followed by the replacement email.");
  process.exit(1);
}

const schema = new URL(databaseUrl).searchParams.get("schema") ?? undefined;
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }, { schema }) });
try {
  await recoverPendingSetupEmail(prisma, currentEmail, replacementEmail);
  console.log("Setup email updated. Try signing in with the new address and select Resend verification email.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
