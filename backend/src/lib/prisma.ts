import { PrismaClient } from "@prisma/client";
import { filterNestedTestRecords, productionRecordWhere, testRecordContext } from "./test-records";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    // Query logging includes bound parameters and would expose imported
    // register PII in development logs. Keep application data out of logs in
    // every environment; routes return explicit safe errors instead.
    // Prisma error messages can also include bound client values. Routes emit
    // sanitised errors; never send raw ORM errors to shared logs.
    log: [],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

prisma.$use(async (params, next) => {
  if (!testRecordContext.getStore()) filterNestedTestRecords(params.model, params.args);
  const filter = productionRecordWhere(params.model);
  if (filter && !testRecordContext.getStore() &&
      ["findMany", "findFirst", "findUnique", "findUniqueOrThrow", "findFirstOrThrow", "count", "aggregate", "groupBy", "updateMany", "deleteMany"].includes(params.action)) {
    params.args ??= {};
    // Extended unique where retains its unique key and adds the test boundary.
    params.args.where = { ...params.args.where, AND: [params.args.where?.AND ?? {}, filter] };
  }
  return next(params);
});

export default prisma;
