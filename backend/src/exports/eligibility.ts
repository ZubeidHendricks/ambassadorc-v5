/**
 * Native sale eligibility shared by the daily export builder and operational
 * pipeline reporting.  This intentionally does not inspect sync or archived
 * register tables.
 */
export function nativeSaleExportEligibilityWhere(saleAlias = "s"): string {
  const s = saleAlias;
  return `
    ${s}."status"='QA_APPROVED'
    AND EXISTS (SELECT 1 FROM clients c WHERE c.id=${s}."clientId" AND c.is_test=false)
    AND EXISTS (
      SELECT 1 FROM "quality_checks" q
       WHERE q."saleId"=${s}."id" AND q."status"='PASSED'
    )
    AND (
      (
        NOT EXISTS (
          SELECT 1 FROM "sale_export_masters" m
           WHERE m."saleId"=${s}."id" AND m."readyForReexport"=true
        )
        AND NOT EXISTS (
          SELECT 1 FROM "bank_detail_repairs" r
           WHERE r."saleId"=${s}."id"
             AND r."status" IN ('OPEN','QA_PENDING','READY_FOR_REEXPORT','REEXPORTED')
        )
        AND (${s}."foxStatus" IS NULL OR ${s}."foxStatus" NOT IN ('u','t1'))
      )
      OR EXISTS (
        SELECT 1
          FROM "sale_export_masters" m
         WHERE m."saleId"=${s}."id"
           AND m."readyForReexport"=true
           AND EXISTS (
             SELECT 1
               FROM (
                 SELECT r."status",r."qaReviewedById",r."qaReviewedAt"
                   FROM "bank_detail_repairs" r
                  WHERE r."saleId"=${s}."id"
                  ORDER BY r."updatedAt" DESC,r."id" DESC
                  LIMIT 1
               ) latest
              WHERE latest."status"='READY_FOR_REEXPORT'
                AND latest."qaReviewedById" IS NOT NULL
                AND latest."qaReviewedAt" IS NOT NULL
           )
      )
    )`;
}