import test from "node:test";
import assert from "node:assert/strict";
import { buildQlink, parseQlink, salaryMonth } from "../src/providers/qlink-xml";
import { buildNetcashFile, parseBankValidation, parseLoadReport, parseUploadToken } from "../src/providers/netcash-file";
import { assertLiveAllowed, requiredSecret } from "../src/providers/config";
import { parseReconciliation } from "../src/providers/reconciliation";
import { xmlLeaves } from "../src/providers/xml";
import { redact } from "../src/providers/redact";
import { resolveJwtSecret } from "../src/lib/jwt-config";
import { NetcashNiwsClient, QlinkXmlClient } from "../src/providers/clients";
import { captureMock, approveMockQa, setupMockPolicy, validateMock } from "../src/providers/mock-case";
import { parseNetcashStatement } from "../src/providers/netcash-statement";
import { parseQlinkSftp, SftpLayout } from "../src/providers/sftp-layout";
const clock=new Date("2026-11-13T12:00:00Z");
const header={user:"MyUserName",password:"MyPassword",key:"XX123YY",month:"202611"};

test("manual p18 communication request has no DATA, uses institution 3396",()=>{
  const xml=buildQlink({...header,trx:6},clock);
  assert.equal(xml,"<QLINK><HDR><TRX>6</TRX><INST>3396</INST><PAY>1</PAY><USER>MyUserName</USER><PSWD>MyPassword</PSWD><KEY>XX123YY</KEY><SALMON>202611</SALMON></HDR></QLINK>");
  assert.throws(()=>buildQlink({...header,trx:6,data:{IDNO:"0000000000000"}},clock));
});
test("manual p18 communication reply source IP gates further calls",()=>{
  assert.equal(parseQlink("<QLINK><HDR><TRX>6</TRX><INST>3396</INST><SRC_IP>54.195.3.54</SRC_IP><MSG>WELCOME TO THE QLINK XML TRANSACTION SERVER</MSG></HDR><DATA/></QLINK>").status,"accepted");
  assert.equal(parseQlink("<QLINK><SRC_IP>164.147.0.25</SRC_IP><MSG>WELCOME TO THE QLINK XML TRANSACTION SERVER</MSG></QLINK>").errorCode,"IP_NOT_WHITELISTED");
  for(const ip of ["54.195.3.54","54.217.142.99"])
    assert.equal(parseQlink(`<QLINK><SRC_IP>${ip}</SRC_IP><MSG>WELCOME TO THE QLINK XML TRANSACTION SERVER</MSG></QLINK>`).status,"accepted");
});
test("manual p12 rejection packets preserve error codes, reject mismatched keys",()=>{
  for(const code of ["1234","7002"]) {
    const xml=`<QLINK><HDR><KEY>XX123YY</KEY></HDR><DATA><ERR_CODE>${code}</ERR_CODE></DATA></QLINK>`;
    assert.equal(parseQlink(xml,"XX123YY").errorCode,code);
    assert.throws(()=>parseQlink(xml,"OTHER"));
  }
});
test("manual p14 enquiry accepts APP_CODE 01, retains employee status",()=>{
  assert.deepEqual(parseQlink("<QLINK><HDR><KEY>XX123YY</KEY></HDR><DATA><APP_CODE>01</APP_CODE><EMP_STATUS>0</EMP_STATUS></DATA></QLINK>","XX123YY"),
    {status:"accepted",key:"XX123YY",errorCode:null,employeeStatus:"0"});
});
test("salary month validation including SAST month boundary",()=>{
  assert.throws(()=>salaryMonth("202610",clock)); assert.throws(()=>salaryMonth("202613",clock));
  assert.throws(()=>salaryMonth("202611",new Date("2026-11-30T23:00:00Z")));
  assert.equal(salaryMonth("202612",clock),"202612");
});
test("QADD builder requires a 4-digit deduction type and integer cents",()=>{
  const data={TRANTYPE:"QADD",EMPL_NO:"00000000",SURNAME:"TEST",INITIALS:"T",IDNO:"0000000000000",REFERENCE_NO:"TEST",AMOUNT:"15000",START_DATE:"20261101",DEDUCT_TYPE:"0201"};
  assert.match(buildQlink({...header,trx:5,data},clock),/<AMOUNT>15000<\/AMOUNT>/);
  assert.throws(()=>buildQlink({...header,trx:5,data:{...data,AMOUNT:"150.00"}},clock));
  assert.throws(()=>buildQlink({...header,trx:5,data:{...data,DEDUCT_TYPE:"3396X"}},clock));
});
const persal={EMPL_NO:"84050039",SURNAME:"TEST",INITIALS:"T",IDNO:"0000000000000",REFERENCE_NO:"LHF0000046",DEDUCT_TYPE:"0201"};
test("SEPDI QUPD: new amount from the 1st of the salary month, optional inflation flag",()=>{
  const m={...header,month:"202701"};
  const xml=buildQlink({...m,trx:5,data:{TRANTYPE:"QUPD",...persal,AMOUNT:"25900",START_DATE:"20270101",INFL_UPD:"Y"}},clock);
  assert.match(xml,/<TRANTYPE>QUPD<\/TRANTYPE>.*<AMOUNT>25900<\/AMOUNT>.*<START_DATE>20270101<\/START_DATE>/);
  assert.throws(()=>buildQlink({...m,trx:5,data:{TRANTYPE:"QUPD",...persal,AMOUNT:"25900",START_DATE:"20261201"}},clock));
  assert.throws(()=>buildQlink({...m,trx:5,data:{TRANTYPE:"QUPD",...persal,AMOUNT:"25900",START_DATE:"20270101",INFL_UPD:"X"}},clock));
  assert.throws(()=>buildQlink({...m,trx:5,data:{TRANTYPE:"QUPD",...persal,REFERENCE_NO:"LHF-46",AMOUNT:"25900",START_DATE:"20270101"}},clock));
});
test("SEPDI QDEL: current premium, balance 0, zero start date, end date before salary month",()=>{
  const m={...header,month:"202701"};
  const ok={TRANTYPE:"QDEL",...persal,AMOUNT:"24900",BALANCE:"0",START_DATE:"00000000",END_DATE:"20261231"};
  assert.match(buildQlink({...m,trx:5,data:ok},clock),/<END_DATE>20261231<\/END_DATE>/);
  assert.throws(()=>buildQlink({...m,trx:5,data:{...ok,END_DATE:"20270131"}},clock));
  assert.throws(()=>buildQlink({...m,trx:5,data:{...ok,BALANCE:"100"}},clock));
  assert.throws(()=>buildQlink({...m,trx:5,data:{...ok,START_DATE:"20270101"}},clock));
});
test("strict parser rejects DTD, malformed XML, duplicate fields and missing outcomes",()=>{
  for(const xml of ['<!DOCTYPE QLINK><QLINK/>','<QLINK><DATA></QLINK>','<QLINK><DATA><ERR_CODE>0</ERR_CODE><ERR_CODE>7002</ERR_CODE></DATA></QLINK>'])
    assert.throws(()=>xmlLeaves(xml));
  assert.throws(()=>parseQlink("<QLINK/>"));
});
const records=[
  {reference:"CUS001",name:"A Customer",accountName:"AB Customer",accountType:"1",branchCode:"632005",accountNumber:"40600000004",amountCents:110200},
  {reference:"CUS002",name:"X Customer",accountName:"X Customer",accountType:"2",branchCode:"198765",accountNumber:"2060000001",amountCents:200000},
];
test("Netcash official example produces tab-delimited H K T F with exact cents total",()=>{
  const file=buildNetcashFile(records,"My Test Batch","20131204","TESTKEY","TESTVENDOR");
  assert.equal(file.split("\r\n")[0],"H\tTESTKEY\t1\tTwoDay\tMy Test Batch\t20131204\tTESTVENDOR");
  assert.equal(file.split("\r\n")[1],"K\t101\t102\t131\t132\t133\t134\t135\t136\t162");
  assert.ok(file.endsWith("F\t2\t310200\t9999\r\n"));
  assert.throws(()=>buildNetcashFile([...records,records[0]],"x","20261113","TESTKEY"));
  assert.throws(()=>buildNetcashFile([{...records[0],name:"inject\nrow"}],"x","20261113","TESTKEY"));
});
test("Netcash token and load report statuses never conflate accepted with collected",()=>{
  assert.equal(parseUploadToken("20000000.2550236530.0483.2.2").status,"submitted");
  assert.equal(parseUploadToken("100").status,"rejected");
  assert.throws(()=>parseUploadToken("garbage"));
  assert.equal(parseLoadReport("###BEGIN\tMY TEST BATCH\tSUCCESSFUL\t01:59 PM\tR1.00\t20160410\n###END\t01:59 PM").status,"accepted");
  assert.equal(parseLoadReport("###BEGIN\tMY TEST BATCH\tSUCCESSFUL WITH ERRORS\nAcc Ref :XI5\tLine :3\tInvalid account\n###END").status,"rejected");
  assert.throws(()=>parseLoadReport("###BEGIN\tx\tSUCCESSFUL"));
});
test("bank-format check is explicitly not ownership proof",()=>{
  assert.equal(parseBankValidation("0").ownershipVerified,false);
  assert.equal(parseBankValidation("2").valid,false);
  assert.throws(()=>parseBankValidation("999"));
});
test("kill switch defaults off, exact true required, approval alone insufficient",()=>{
  for(const env of [{},{PROVIDER_LIVE_SUBMISSIONS_ENABLED:"false"},{PROVIDER_LIVE_SUBMISSIONS_ENABLED:"TRUE"}])
    assert.throws(()=>assertLiveAllowed(true,env),/not true/);
  assert.throws(()=>assertLiveAllowed(false,{PROVIDER_LIVE_SUBMISSIONS_ENABLED:"true"}),/admin approval/);
  assert.throws(()=>assertLiveAllowed(true,{PROVIDER_LIVE_SUBMISSIONS_ENABLED:"true"}),/commissioning/);
});
test("clients do not invoke network when mutation is blocked or secret missing",async()=>{
  let calls=0;
  const transport=(async()=>{calls++;throw new Error("Must not reach network");}) as typeof fetch;
  const audit=async()=>{};
  await assert.rejects(new NetcashNiwsClient(audit,transport).uploadBatch("file",true));
  await assert.rejects(new QlinkXmlClient(audit,transport).submitDeduction(true));
  await assert.rejects(new QlinkXmlClient(audit,transport).maintainDeduction(true));
  await assert.rejects(new QlinkXmlClient(audit,transport).employeeEnquiry());
  assert.equal(calls,0);
  assert.throws(()=>requiredSecret("JWT_SECRET",{}),/Missing Replit Secret/);
});
test("reconciliation fails closed for real files and checks duplicate/malformed rows",()=>{
  const csv="reference,amountCents,status,errorCode\nTEST,15900,collected,";
  assert.equal(parseReconciliation(csv)[0].status,"collected");
  assert.throws(()=>parseReconciliation(csv,"live"));
  assert.throws(()=>parseReconciliation(csv+"\nTEST,15900,unpaid,1"));
  assert.throws(()=>parseReconciliation("bad header\nTEST,0,collected,"));
});
test("audit redaction removes credentials in nested values and XML/file headers",()=>{
  assert.equal((redact({password:"dummy",nested:{ServiceKey:"dummy"}}) as any).nested.ServiceKey,"[REDACTED]");
  assert.equal(redact("<QLINK><PSWD>dummy</PSWD><USER>dummy</USER></QLINK>"),"<QLINK><PSWD>[REDACTED]</PSWD><USER>[REDACTED]</USER></QLINK>");
  assert.equal(redact("H\tdummy\t1\tTwoDay"),"H\t[REDACTED]\t1\tTwoDay");
});
test("JWT refuses production without secret and uses configured value exclusively",()=>{
  assert.throws(()=>resolveJwtSecret({NODE_ENV:"production"}),/startup refused/);
  assert.throws(()=>resolveJwtSecret({NODE_ENV:"development",REPLIT_DEPLOYMENT:"1"}),/startup refused/);
  assert.throws(()=>resolveJwtSecret({NODE_ENV:"production",JWT_SECRET:"  "}));
  assert.equal(resolveJwtSecret({NODE_ENV:"test",JWT_SECRET:"unit-test-only"}),"unit-test-only");
  assert.equal(resolveJwtSecret({NODE_ENV:"development"}),"fallback-dev-secret-change-me");
});
test("mock capture-to-validation enforces QA, consent and policy ordering",()=>{
  const captured=captureMock("MOCKTEST",15900);
  assert.throws(()=>setupMockPolicy(captured),/QA approval/);
  assert.throws(()=>approveMockQa(captured,false),/consent/);
  assert.throws(()=>validateMock(captured),/policy setup/);
  assert.equal(validateMock(setupMockPolicy(approveMockQa(captured,true))).stage,"validated");
});
test("Netcash full statement parser retains unpaid/reversal reason and exact cents",()=>{
  const result=parseNetcashStatement("20261112\tOBL\t0\tOpening Balance\t0.0000\t+\t0\n20261112\tDRU\t42\tDebit unpaid -Code:26\t159.0000\t-\t0\tTEST\t\t\n20261112\tCBL\t0\tClosing Balance\t0.0000\t+\t0");
  assert.equal(result[1].status,"unpaid");assert.equal(result[1].amountCents,15900);assert.equal(result[1].errorCode,"26");
  assert.throws(()=>parseNetcashStatement("20261112\tDRU\t42\tunpaid\t159.0000\t-\t0"));
});
test("SFTP parser requires supplied layout and rejects truncated/unknown/duplicate records",()=>{
  const layout:SftpLayout={recordLength:19,reference:[0,6],amountCents:[6,12],status:[12,13],errorCode:[13,19],statusCodes:{C:"collected",U:"unpaid",R:"reversed"}};
  const line="TEST01"+"015900"+"C"+"      ";
  assert.throws(()=>parseQlinkSftp(line),/unconfigured/);
  assert.deepEqual(parseQlinkSftp(line,layout),[{reference:"TEST01",amountCents:15900,status:"collected",errorCode:""}]);
  assert.throws(()=>parseQlinkSftp(line+"\n"+line,layout),/Duplicate/);
  assert.throws(()=>parseQlinkSftp(line.slice(0,-1),layout),/length/);
  assert.throws(()=>parseQlinkSftp(line.replace("C","X"),layout),/unmapped/);
});
test("QA TRX 5 reply (30 Nov 2026): ERR_CODE 0 with APP_CODE 01 is accepted",()=>{
  const xml="<QLINK><HDR><KEY>CTXQUPD01</KEY></HDR><DATA><TRANTYPE>QUPD</TRANTYPE><AMOUNT>0000025900</AMOUNT><ERR_CODE>0</ERR_CODE><APP_CODE>01</APP_CODE><WEB_FUNCTION_LOG_ID>112887104</WEB_FUNCTION_LOG_ID></DATA></QLINK>";
  assert.equal(parseQlink(xml,"CTXQUPD01").status,"accepted");
});
