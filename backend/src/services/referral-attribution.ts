import { Prisma, PrismaClient } from "@prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

export async function resolveReferralAttribution(
  db: Db,
  input: {
    leadId?: number | null;
    referralId?: number | null;
    clientCellphone?: string | null;
    clientIdNumber?: string | null;
  }
) {
  if (!input.leadId && !input.referralId) {
    return { leadId: null, referralId: null, attributedAmbassadorId: null };
  }
  const lead = input.leadId
    ? await db.lead.findUnique({
        where: { id: input.leadId },
        select: { id: true, referralId: true, ambassadorId: true, contactNo: true, idNumber: true },
      })
    : null;
  if (input.leadId && !lead) throw new Error("Attributed lead was not found.");

  const referralId = input.referralId ?? lead?.referralId;
  if (!referralId) throw new Error("The selected lead is not linked to a referral and cannot be attributed.");
  const referral = await db.referral.findUnique({
    where: { id: referralId },
    select: {
      id: true,
      ambassadorId: true,
      lead: { select: { id: true, contactNo: true, idNumber: true } },
    },
  });
  if (!referral) throw new Error("Attributed referral was not found.");
  if (lead && lead.referralId !== referral.id) throw new Error("leadId and referralId do not identify the same referral.");
  if (lead && lead.ambassadorId !== referral.ambassadorId) throw new Error("Lead and referral ambassadors do not match.");
  if (referral.lead && lead && referral.lead.id !== lead.id) throw new Error("Referral is linked to a different lead.");
  const attributedLead = lead ?? referral.lead;
  if (!attributedLead) throw new Error("The referral has no linked CRM lead and cannot be attributed.");

  const digits = (value?: string | null) => String(value ?? "").replace(/\D/g, "");
  const normalizedMobile = (value?: string | null) => {
    const raw = digits(value);
    return raw.startsWith("27") ? raw.slice(2) : raw.startsWith("0") ? raw.slice(1) : raw;
  };
  const mobileMatches = Boolean(
    input.clientCellphone
    && attributedLead.contactNo
    && normalizedMobile(input.clientCellphone) === normalizedMobile(attributedLead.contactNo)
  );
  const idMatches = Boolean(
    input.clientIdNumber
    && attributedLead.idNumber
    && digits(input.clientIdNumber) === digits(attributedLead.idNumber)
  );
  if (!mobileMatches && !idMatches) {
    throw new Error("The sale client does not match the attributed referral lead's cellphone or ID number.");
  }

  return {
    leadId: attributedLead.id,
    referralId: referral.id,
    attributedAmbassadorId: referral.ambassadorId,
  };
}
