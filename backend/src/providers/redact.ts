// Apply before persistence, not merely when displaying an audit.
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) =>
    [k, /password|pswd|user(name)?$|servicekey|vendor.*key|accountnumber|idnumber|idno/i.test(k) ? "[REDACTED]" : redact(v)]));
  if (typeof value !== "string") return value;
  let text = value.replace(/<(PSWD|USER|NEWPSWD|ServiceKey|AccountNumber|IDNO)(\s[^>]*)?>[\s\S]*?<\/\1>/gi,
    "<$1>[REDACTED]</$1>").replace(/^(H\t)[^\t]+/gm, "$1[REDACTED]");
  for (const name of ["JWT_SECRET","QLINK_XML_USER","QLINK_XML_PASSWORD","NETCASH_ACCOUNT_SERVICE_KEY","NETCASH_DEBIT_ORDER_KEY","NETCASH_SOFTWARE_VENDOR_KEY","NETCASH_RISK_REPORTS_SERVICE_KEY"]) {
    const v = process.env[name];
    if (v) text = text.split(v).join("[REDACTED]");
  }
  return text;
}
