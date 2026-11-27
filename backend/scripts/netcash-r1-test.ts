// One-off R1 Netcash debit order test. Reads the account from Replit Secrets; never prints it in full.
// Dry run by default. With --upload it sends the batch UNAUTHORISED; it must be authorised in the Netcash portal.
import { NetcashNiwsClient } from "../src/providers/clients";
import { parseUploadToken } from "../src/providers/netcash-file";
async function main() {
  const acct = (process.env.NETCASH_TEST_ACCOUNT ?? "").replace(/\s/g, "");
  const holder = (process.env.NETCASH_TEST_HOLDER ?? "").trim();
  const date = process.argv.find(a => /^\d{8}$/.test(a)) ?? "20261201";
  const upload = process.argv.includes("--upload");
  const reference = (process.argv.find(a => a.startsWith("--ref="))?.slice(6) ?? "LSR1TEST01").toUpperCase();
  if (!acct || !holder) throw new Error("Set NETCASH_TEST_ACCOUNT and NETCASH_TEST_HOLDER in Secrets, then open a new shell");
  const c = new NetcashNiwsClient(async (kind: string) => { console.log("audit:", kind); });
  const masked = "*".repeat(Math.max(acct.length - 4, 0)) + acct.slice(-4);
  console.log("Account", masked, "| holder", holder, "| FNB savings 250655 | R1.00 | action date", date);
  console.log("Bank validation:", await c.validateBankAccount(acct, "250655", "2"));
  const file = c.buildBatch([{ reference, name: holder, accountName: holder, accountType: "2",
    branchCode: "250655", accountNumber: acct, amountCents: 100 }], "Cortex R1 test", date);
  console.log(file.replace(acct, masked).replace(/^H\t[^\t]+/, "H\t<service key>"));
  if (!upload) { console.log("DRY RUN ONLY. Nothing sent. Re-run with --upload to send it unauthorised."); return; }
  const token = parseUploadToken(await (c as any).call("niws_nif", "BatchFileUpload",
    { ServiceKey: process.env.NETCASH_DEBIT_ORDER_KEY!.trim(), File: file }));
  console.log("Upload:", token);
  if (token.fileToken) for (let i = 0; i < 6; i++) {
    await new Promise(r => setTimeout(r, 10_000));
    const rep = await c.uploadReport(token.fileToken);
    console.log("Load report:", JSON.stringify(rep));
    if (rep.status !== "submitted") break;
  }
  console.log("Batch is UNAUTHORISED. Ian must authorise it in the Netcash portal before the cut-off.");
}
main().catch(e => { console.error(e.message); process.exit(1); });
