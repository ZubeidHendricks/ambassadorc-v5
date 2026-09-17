import { Response } from "express";
import prisma from "../lib/prisma";
import { AuthRequest } from "../middleware/auth";

type AccountLookup = (id: number) => Promise<{ id: number; role: string; isActive: boolean } | null>;
let accountLookup: AccountLookup = (id) => prisma.ambassador.findUnique({
  where: { id }, select: { id: true, role: true, isActive: true },
});

/** Test-only seam for authorization behavior. */
export function setFreshAdminAccountLookupForTests(lookup?: AccountLookup) {
  accountLookup = lookup ?? ((id) => prisma.ambassador.findUnique({
    where: { id }, select: { id: true, role: true, isActive: true },
  }));
}

export async function requireFreshAdmin(req: AuthRequest, res: Response, message = "Only administrators may access historical master registers."): Promise<number | null> {
  res.setHeader("Cache-Control", "no-store");
  const id = req.ambassador?.id;
  if (!Number.isSafeInteger(id) || id! < 1) {
    res.status(401).json({ success: false, error: "Authentication required." });
    return null;
  }
  const current = await accountLookup(id!);
  if (!current?.isActive) {
    res.status(401).json({ success: false, error: "Your account is inactive or no longer exists." });
    return null;
  }
  if (current.role !== "ADMIN") {
    res.status(403).json({ success: false, error: message });
    return null;
  }
  return current.id;
}