import { Router, Response } from "express";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import rateLimit from "express-rate-limit";
import prisma from "../lib/prisma";
import { signToken } from "../lib/jwt";
import { loginSchema, setupAdminSchema } from "../lib/validators";
import { authenticate, AuthRequest } from "../middleware/auth";

const router = Router();
const FIRST_ADMIN_ADVISORY_LOCK = 4_386_120_617;

// Bootstrap is deliberately much more restrictive than normal authentication.
// This limiter is local to the sensitive endpoint so changing the login limit
// cannot accidentally weaken the first-admin creation path.
const setupAdminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    code: "FIRST_ADMIN_SETUP_RATE_LIMITED",
    error: "Too many setup attempts. Please try again later.",
  },
});

function configuredSetupKey(): string | null {
  const key = process.env.FIRST_ADMIN_SETUP_KEY;
  // A deployment owner must provide a long, randomly generated secret. Treat
  // absent, short, or oversized environment values exactly like an unset key;
  // availability and POST therefore cannot enable a weak configuration.
  return key && key.length >= 32 && key.length <= 512 ? key : null;
}

function keysMatch(supplied: string, configured: string): boolean {
  // Compare fixed-length SHA-256 digests, rather than variable-length source
  // strings. This avoids both a length short-circuit and timing differences.
  const suppliedDigest = crypto.createHash("sha256").update(supplied, "utf8").digest();
  const configuredDigest = crypto.createHash("sha256").update(configured, "utf8").digest();
  return crypto.timingSafeEqual(suppliedDigest, configuredDigest);
}

async function setupAvailability() {
  if (!configuredSetupKey()) return { available: false, status: "NOT_CONFIGURED" as const };

  const accountCount = await prisma.ambassador.count();
  return accountCount === 0
    ? { available: true, status: "READY" as const }
    : { available: false, status: "UNAVAILABLE" as const };
}

// ─── POST /api/auth/register ────────────────────────────────────────────────

router.post("/register", async (req: AuthRequest, res: Response) => {
  res.status(403).json({
    success: false,
    code: "REGISTRATION_CLOSED",
    error: "Public registration is closed. Ambassador access is referral-only and accounts are provisioned by an administrator.",
  });
});

// ─── GET /api/auth/setup-admin ──────────────────────────────────────────────

// This endpoint intentionally returns availability only. It never reports,
// accepts, or logs the configured setup secret.
router.get("/setup-admin", async (_req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: await setupAvailability() });
  } catch (error) {
    console.error("First-admin availability check failed", { name: (error as Error).name });
    res.status(500).json({
      success: false,
      error: "Unable to check first administrator setup.",
    });
  }
});

// ─── POST /api/auth/setup-admin ─────────────────────────────────────────────

router.post("/setup-admin", setupAdminLimiter, async (req: AuthRequest, res: Response) => {
  const configuredKey = configuredSetupKey();
  if (!configuredKey) {
    res.status(403).json({
      success: false,
      code: "FIRST_ADMIN_SETUP_DISABLED",
      error: "First administrator setup is not configured.",
    });
    return;
  }

  const validation = setupAdminSchema.safeParse(req.body);
  if (!validation.success) {
    res.status(400).json({
      success: false,
      error: "Validation failed",
      details: validation.error.flatten().fieldErrors,
    });
    return;
  }

  const input = validation.data;
  if (!keysMatch(input.setupKey, configuredKey)) {
    res.status(401).json({
      success: false,
      code: "FIRST_ADMIN_SETUP_KEY_INVALID",
      error: "The setup key is not valid.",
    });
    return;
  }

  try {
    // The transaction-level advisory lock serializes bootstrap attempts even
    // when they arrive through separate application instances. The account
    // count is rechecked *after* acquiring the lock; any account of any role
    // permanently closes this elevation path.
    const administrator = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(${FIRST_ADMIN_ADVISORY_LOCK})`;

      if (await tx.ambassador.count() !== 0) return null;

      const passwordHash = await bcrypt.hash(input.password, 12);
      const created = await tx.ambassador.create({
        data: {
          firstName: input.firstName,
          lastName: input.lastName,
          mobileNo: input.mobileNo,
          passwordHash,
          email: input.email,
          province: "GAUTENG",
          department: "Administration",
          acceptTerms: true,
          isActive: true,
          role: "ADMIN",
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          mobileNo: true,
          email: true,
          isActive: true,
          role: true,
          createdAt: true,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: String(created.id),
          action: "FIRST_ADMIN_SETUP",
          entity: "Ambassador",
          entityId: String(created.id),
          // Credential values, mobile number, email, and names are
          // deliberately excluded from the audit metadata.
          details: { role: "ADMIN", source: "FIRST_ADMIN_SETUP" },
          ipAddress: req.ip ?? null,
        },
      });

      return created;
    });

    if (!administrator) {
      res.status(409).json({
        success: false,
        code: "FIRST_ADMIN_SETUP_UNAVAILABLE",
        error: "First administrator setup is no longer available.",
      });
      return;
    }

    // Do not create a session or return a token here. The administrator must
    // authenticate through the normal login flow after setup succeeds.
    res.status(201).json({
      success: true,
      data: {
        id: administrator.id,
        role: administrator.role,
        isActive: administrator.isActive,
      },
    });
  } catch (error) {
    // Do not log request bodies: this route receives a setup key and password.
    console.error("First-admin setup failed", { name: (error as Error).name });
    res.status(500).json({
      success: false,
      error: "Unable to complete first administrator setup.",
    });
  }
});

// ─── POST /api/auth/login ───────────────────────────────────────────────────

router.post("/login", async (req: AuthRequest, res: Response) => {
  try {
    const validation = loginSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const { mobileNo, password } = validation.data;

    // Find ambassador by mobile number
    const ambassador = await prisma.ambassador.findUnique({
      where: { mobileNo },
    });

    if (!ambassador) {
      res.status(401).json({
        success: false,
        error: "Invalid mobile number or password.",
      });
      return;
    }

    if (!ambassador.isActive) {
      res.status(403).json({
        success: false,
        error: "This account has been deactivated. Please contact support.",
      });
      return;
    }

    // Verify password against bcrypt hash
    const passwordValid = await bcrypt.compare(password, ambassador.passwordHash);

    if (!passwordValid) {
      res.status(401).json({
        success: false,
        error: "Invalid mobile number or password.",
      });
      return;
    }

    // Generate JWT (include role so middleware and frontend can use it)
    const token = signToken({ id: ambassador.id, mobileNo: ambassador.mobileNo, role: ambassador.role });

    // Return profile without passwordHash
    const { passwordHash: _, ...profile } = ambassador;

    res.json({
      success: true,
      data: {
        token,
        ambassador: profile,
      },
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred during login.",
    });
  }
});

// ─── GET /api/auth/me ───────────────────────────────────────────────────────

router.get("/me", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const ambassador = await prisma.ambassador.findUnique({
      where: { id: req.ambassador!.id },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        mobileNo: true,
        email: true,
        province: true,
        department: true,
        shopSteward: true,
        union: true,
        town: true,
        location: true,
        acceptTerms: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
        role: true,
        tier: true,
        uniqueCode: true,
        assignedCampaignId: true,
      },
    });

    if (!ambassador) {
      res.status(404).json({
        success: false,
        error: "Ambassador not found.",
      });
      return;
    }

    res.json({
      success: true,
      data: ambassador,
    });
  } catch (error) {
    console.error("Get profile error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

export default router;
