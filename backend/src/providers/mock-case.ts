// Isolated domain fixture. Never creates a deliverable policy or triggers sales agents.
export interface MockCase {
  reference: string;
  amountCents: number;
  stage: "captured"|"qa_approved"|"policy_created"|"validated";
  policyReference?: string;
  ownershipVerified: false;
}
export function captureMock(reference: string, amountCents: number): MockCase {
  if (!/^[A-Z0-9]{1,40}$/.test(reference) || !Number.isInteger(amountCents) || amountCents<=0)
    throw new Error("Mock capture requires a reference and positive premium");
  return {reference,amountCents,stage:"captured",ownershipVerified:false};
}
export function approveMockQa(record: MockCase, consent: boolean): MockCase {
  if(record.stage!=="captured" || !consent) throw new Error("Mock QA requires captured data and test consent");
  return {...record,stage:"qa_approved"};
}
export function setupMockPolicy(record: MockCase): MockCase {
  if(record.stage!=="qa_approved") throw new Error("Mock policy setup requires QA approval");
  return {...record,stage:"policy_created",policyReference:"SIM"+record.reference};
}
export function validateMock(record: MockCase): MockCase {
  if(record.stage!=="policy_created" || !record.policyReference) throw new Error("Mock validation requires policy setup");
  return {...record,stage:"validated"};
}
