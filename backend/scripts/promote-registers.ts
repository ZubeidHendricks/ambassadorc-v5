import { previewPromotion, promoteRegisters } from "../src/services/register-promotion";

async function main() {
  const adminId = Number(process.argv[2]);
  const confirmation = process.argv[3];
  if (!Number.isSafeInteger(adminId) || adminId < 1 || confirmation !== "IMPORT_UNVERIFIED_RECORDS") {
    throw new Error("Usage: tsx scripts/promote-registers.ts <adminId> IMPORT_UNVERIFIED_RECORDS");
  }
  const preview = await previewPromotion();
  console.log(JSON.stringify({ preview }, null, 2));
  const result = await promoteRegisters(adminId, preview.fingerprint);
  console.log(JSON.stringify({ result }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Promotion failed.");
  process.exitCode = 1;
});