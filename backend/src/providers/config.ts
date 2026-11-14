export type Provider = "NETCASH" | "QLINK";
export function requiredSecret(name: string, env = process.env): string {
  const value = env[name];
  if (!value?.trim()) throw new Error(`Missing Replit Secret: ${name}`);
  return value;
}
export const requiredKeys = {
  NETCASH: ["NETCASH_ACCOUNT_SERVICE_KEY", "NETCASH_DEBIT_ORDER_KEY"],
  QLINK: ["QLINK_XML_USER", "QLINK_XML_PASSWORD"],
};
export function providerStatus() {
  return {
    liveEnabled: process.env.PROVIDER_LIVE_SUBMISSIONS_ENABLED === "true",
    liveAvailable: false,
    jwtConfigured: !!process.env.JWT_SECRET?.trim(),
    missing: Object.fromEntries(Object.entries(requiredKeys).map(([k, names]) =>
      [k, names.filter(n => !process.env[n]?.trim())])),
    warnings: [
      "Mock mode never contacts providers or updates real policy payment records.",
      "Bank-format validation does NOT prove account ownership.",
      "Live submissions are locked pending approved test-client sign-off. Netcash release is manual in its portal.",
      "Q-Link SFTP connection and production file layout are not configured. Reconciliation CSV is mock-only.",
    ],
  };
}
export function assertLiveAllowed(approved: boolean, env = process.env) {
  if (env.PROVIDER_LIVE_SUBMISSIONS_ENABLED !== "true")
    throw new Error("Live submissions blocked: PROVIDER_LIVE_SUBMISSIONS_ENABLED is not true");
  if (!approved) throw new Error("Live submissions blocked: this batch needs admin approval");
  // Separate commissioning lock: adding credentials or changing a flag cannot enable deductions.
  throw new Error("Live submissions locked pending approved test client and provider commissioning");
}
export function blockLegacyProvider() {
  throw new Error("Legacy provider calls disabled. Use the audited provider console in mock/dry-run mode.");
}
