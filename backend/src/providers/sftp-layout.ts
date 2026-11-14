import { ReconciliationRow } from "./reconciliation";
// Adapter for a provider-approved fixed-width SFTP layout. No connection or guessed offsets.
export interface SftpLayout {
  recordLength: number;
  reference: [number,number];
  amountCents: [number,number];
  status: [number,number];
  errorCode: [number,number];
  statusCodes: Record<string,ReconciliationRow["status"]>;
}
export function parseQlinkSftp(text: string, layout?: SftpLayout): ReconciliationRow[] {
  if (!layout) throw new Error("Q-Link SFTP layout unconfigured: obtain the official collection-file specification");
  if (!Number.isInteger(layout.recordLength) || layout.recordLength<1 || layout.recordLength>10000 ||
      text.length>1_000_000) throw new Error("Invalid SFTP layout or file size");
  const ranges=[layout.reference,layout.amountCents,layout.status,layout.errorCode];
  for(const [start,end] of ranges)
    if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||end>layout.recordLength)
      throw new Error("Invalid SFTP field boundaries");
  const lines=text.replace(/\r\n/g,"\n").replace(/\n$/,"").split("\n");
  const seen=new Set<string>();
  return lines.map(line=>{
    if(line.length!==layout.recordLength) throw new Error("SFTP record length mismatch");
    const value=(range:[number,number])=>line.slice(...range).trim();
    const reference=value(layout.reference), amount=value(layout.amountCents), code=value(layout.status);
    if(!reference || !/^\d+$/.test(amount) || !Number.isSafeInteger(Number(amount)) || Number(amount)<=0 ||
        !Object.hasOwn(layout.statusCodes,code) || !["collected","unpaid","reversed"].includes(layout.statusCodes[code]))
      throw new Error("Invalid or unmapped SFTP record");
    if(seen.has(reference)) throw new Error("Duplicate SFTP reference");
    seen.add(reference);
    return {reference,amountCents:Number(amount),status:layout.statusCodes[code],errorCode:value(layout.errorCode)};
  });
}
