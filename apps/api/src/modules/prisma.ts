import { PrismaClient, PrismaPg, type Prisma } from "@parcelis/db";
import { getDatabaseConfig } from "./database-config.mts";
import { registerApiCleanup } from "./runtime-cleanup.mts";

const databaseGlobal = globalThis as typeof globalThis & { parcelisPrisma?: PrismaClient };

export function createPrismaClient(
  connectionString: string,
  schema: string,
  transactionOptions?: Prisma.PrismaClientOptions["transactionOptions"],
) {
  const url = new URL(connectionString);
  // Raw queries use the connection search path, while Prisma queries qualify table names.
  const searchPath = `"${schema.replaceAll('"', '""')}"`.replace(/[\\\s]/g, "\\$&");
  const options = url.searchParams.get("options");
  url.searchParams.set("options", [options, `-c search_path=${searchPath}`].filter(Boolean).join(" "));
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href }, { schema }), transactionOptions });
}

export function getPrisma() {
  if (!databaseGlobal.parcelisPrisma) {
    const { connectionString, schema } = getDatabaseConfig();
    const client = createPrismaClient(connectionString, schema);
    registerApiCleanup(() => client.$disconnect());
    databaseGlobal.parcelisPrisma = client;
  }
  return databaseGlobal.parcelisPrisma;
}
