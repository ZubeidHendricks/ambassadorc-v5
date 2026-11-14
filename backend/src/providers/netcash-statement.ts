// Official Full Daily Statement layout: 10 tab-delimited columns, terminated by CBL.
// Non-collection ledger entries are retained but never treated as paid premiums.
export function parseNetcashStatement(text: string) {
  if (text.length > 1_000_000) throw new Error("Statement too large");
  const lines=text.trim().split(/\r?\n/).map(line=>line.split("\t"));
  if (lines.at(-1)?.[1]!=="CBL") throw new Error("Incomplete statement: closing balance missing");
  const seen=new Set<string>();
  return lines.map(cols=>{
    const [date,type,transactionId,description,amount,symbol,vat,extra1="",extra2="",extra3=""]=cols;
    if(cols.length<7 || cols.length>10 || !/^(\d{8}|\d{4}-\d{2}-\d{2})$/.test(date) ||
      !/^[A-Z]{3}$/.test(type) || !/^\d+$/.test(transactionId) ||
      !/^\d+(\.\d{1,4})?$/.test(amount) || !["+", "-"].includes(symbol))
      throw new Error("Invalid Netcash statement record");
    const [whole,fraction=""]=amount.split(".");
    if (fraction.padEnd(4,"0").slice(2)!=="00") throw new Error("Sub-cent collection amount requires manual review");
    const amountCents=Number(whole)*100+Number(fraction.padEnd(2,"0").slice(0,2));
    if(!Number.isSafeInteger(amountCents)) throw new Error("Statement amount out of range");
    if(!["OBL","CBL"].includes(type)) {
      if(seen.has(transactionId)) throw new Error("Duplicate statement transaction ID");
      seen.add(transactionId);
    }
    const status = ["TDD","SDD","DCS"].includes(type) ? "collected" :
      ["DRU","DCU"].includes(type) ? "unpaid" : ["DCD","DRC"].includes(type) ? "reversed" : "unmapped";
    return {date,type,transactionId,description,amountCents,symbol,vat,reference:extra1,extra2,extra3,status,
      errorCode:description.match(/Code:\s*(\d+)/i)?.[1] ?? null};
  });
}
