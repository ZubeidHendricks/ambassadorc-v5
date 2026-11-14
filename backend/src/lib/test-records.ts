import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma } from "@prisma/client";

// Only Document Delivery may opt into test data. No query-string bypass.
export const testRecordContext = new AsyncLocalStorage<boolean>();
export const withTestRecords = <T>(fn: () => T): T => testRecordContext.run(true, fn);
export function productionRecordWhere(model: string | undefined): object | null {
  if (model === "Client") return { isTest: false };
  if (["Policy", "Sale", "DebitOrder", "Payment", "WelcomePack", "DocumentView", "ESignature", "CallbackRequest"].includes(model ?? ""))
    return { client: { isTest: false } };
  if (["QualityCheck", "Commission", "SaleExportMaster", "BankDetailRepair", "ActivationEarning", "Dependant"].includes(model ?? ""))
    return { sale: { client: { isTest: false } } };
  if (model === "PremiumChange") return { policy: { client: { isTest: false } } };
  return null;
}

// Prisma middleware is not invoked for nested relations or relation counts.
// Constrain those as well, so product/agent dashboards cannot count test sales.
export function filterNestedTestRecords(model: string | undefined, args: any) {
  const info = Prisma.dmmf.datamodel.models.find(m => m.name === model);
  if (!info || !args) return;
  for (const selection of [args.include, args.select]) {
    if (!selection) continue;
    for (const field of info.fields.filter(f => f.kind === "object")) {
      const filter = productionRecordWhere(field.type);
      if (selection[field.name]) {
        let nested = selection[field.name];
        if (nested === true) nested = selection[field.name] = {};
        if (field.isList && filter)
          nested.where = { AND: [nested.where ?? {}, filter] };
        filterNestedTestRecords(field.type, nested);
      }
    }
    if (selection._count) {
      if (selection._count === true) selection._count = { select: Object.fromEntries(
        info.fields.filter(f => f.kind === "object" && f.isList).map(f => [f.name, true])) };
      for (const field of info.fields.filter(f => f.kind === "object" && f.isList)) {
        const filter = productionRecordWhere(field.type);
        if (selection._count.select?.[field.name] && filter) {
          const count = selection._count.select[field.name];
          selection._count.select[field.name] = { where: { AND: [count === true ? {} : count.where ?? {}, filter] } };
        }
      }
    }
  }
}
