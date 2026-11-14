export function resolveJwtSecret(env: NodeJS.ProcessEnv = process.env): string {
  if (env.JWT_SECRET?.trim()) return env.JWT_SECRET;
  if (env.NODE_ENV === "production" || env.REPLIT_DEPLOYMENT === "1")
    throw new Error("Missing Replit Secret: JWT_SECRET. Production startup refused.");
  // Temporary development-only compatibility explicitly requested by the owner.
  return "fallback-dev-secret-change-me";
}
