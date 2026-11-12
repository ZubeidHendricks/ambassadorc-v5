import { XMLParser, XMLValidator } from "fast-xml-parser";

const NS = "http://tempuri.org/";
export const CONTRACT = "http://schemas.datacontract.org/2004/07/NC.DG.TMS.C.WCF.NIWS";
const parser = new XMLParser({ removeNSPrefix: true, parseTagValue: false, ignoreAttributes: true });
export const escapeXml = (value: string) => value.replace(/[<>&"']/g, c =>
  ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]!));
export const element = (name: string, value: string) => `<${name}>${escapeXml(value)}</${name}>`;

export function parseXml(xml: string): any {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true)
    throw new Error("Netcash returned invalid XML.");
  return parser.parse(xml);
}

// Deliberately read-only: no batch upload, mandate creation or funds-release method.
const operations = new Set(["ValidateServiceKey", "ValidateBankAccount", "ValidateId", "GetBankListWithDefaultBranchCode"]);
export async function soapCall(operation: string, content: string, fetcher: typeof fetch = fetch): Promise<any> {
  if (!operations.has(operation)) throw new Error("Netcash operation is not enabled.");
  const partner = operation === "ValidateServiceKey";
  const endpoint = `https://ws.netcash.co.za/NIWS/niws_${partner ? "partner" : "validation"}.svc`;
  const action = `${NS}INIWS_${partner ? "Partner" : "Validation"}/${operation}`;
  const envelopeNS = partner ? "http://www.w3.org/2003/05/soap-envelope" : "http://schemas.xmlsoap.org/soap/envelope/";
  const header = partner ? `<s:Header><a:Action s:mustUnderstand="1">${action}</a:Action><a:To s:mustUnderstand="1">${endpoint}</a:To></s:Header>` : "";
  const body = `<s:Envelope xmlns:s="${envelopeNS}" xmlns:a="http://www.w3.org/2005/08/addressing">${header}<s:Body><${operation} xmlns="${NS}">${content}</${operation}></s:Body></s:Envelope>`;
  let response: Response;
  try {
    response = await fetcher(endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: partner
        ? { "Content-Type": `application/soap+xml; charset=utf-8; action="${action}"` }
        : { "Content-Type": "text/xml; charset=utf-8", SOAPAction: `"${action}"` },
      body,
    });
  } catch {
    throw new Error("Netcash connection failed or timed out. No automatic retry was made.");
  }
  const xml = await response.text();
  if (xml.length > 2_000_000) throw new Error("Netcash response exceeded the size limit.");
  const parsed = parseXml(xml);
  const soapBody = parsed.Envelope?.Body;
  // Never expose provider fault text: it can echo credentials and customer data.
  if (soapBody?.Fault || !response.ok) throw new Error("Netcash returned a SOAP/HTTP error. No automatic retry was made.");
  const result = soapBody?.[`${operation}Response`]?.[`${operation}Result`];
  if (result === undefined || result === null) throw new Error("Netcash response is missing its expected result.");
  return result;
}

export function accountTypeCode(type: string): string {
  const code = ({ CURRENT: "1", CHEQUE: "1", SAVINGS: "2", TRANSMISSION: "3", "1": "1", "2": "2", "3": "3" } as Record<string,string>)[String(type).toUpperCase()];
  if (!code) throw new Error("Choose Current/Cheque, Savings or Transmission.");
  return code;
}
