import jwt from "jsonwebtoken";

// Tokens must be signed with a real secret — a hardcoded fallback would let
// anyone forge valid auth tokens. JWT_SECRET takes precedence; SESSION_SECRET
// (already provisioned as a Replit secret) is an acceptable alternative.
const JWT_SECRET = process.env.JWT_SECRET || process.env.SESSION_SECRET;
if (!JWT_SECRET) {
  throw new Error(
    "JWT_SECRET (or SESSION_SECRET) must be set — refusing to start with no token-signing secret."
  );
}
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "7d";

export interface JwtPayload {
  id: number;
  mobileNo: string;
  role?: string;
}

export function signToken(payload: JwtPayload): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN as any });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET) as JwtPayload;
}
