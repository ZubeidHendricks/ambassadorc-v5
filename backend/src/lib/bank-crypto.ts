import crypto from "crypto";

/**
 * Bank-detail ciphertext is deliberately a small, self-contained wire format
 * so the repair route and the export engine can exchange values without
 * storing a key identifier or plaintext in the database:
 *
 *   base64(iv).base64(authTag).base64(ciphertext)
 *
 * The export content wrapper uses the same AES-256-GCM primitive but adds a
 * versioned prefix so the download route can distinguish encrypted content
 * from legacy non-sensitive CSV files.
 */
export const ENCRYPTED_EXPORT_CONTENT_PREFIX = "aes256gcm:v1:";

export function getBankDetailsEncryptionKey(): Buffer | null {
  const raw = process.env.BANK_DETAILS_ENCRYPTION_KEY;
  if (!raw) return null;
  try {
    const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

function encryptValue(value: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${ciphertext.toString("base64")}`;
}

function decryptValue(value: string, key: Buffer): string {
  const parts = value.split(".");
  if (parts.length !== 3) throw new Error("Encrypted value has an invalid format.");
  const iv = Buffer.from(parts[0], "base64");
  const authTag = Buffer.from(parts[1], "base64");
  const ciphertext = Buffer.from(parts[2], "base64");
  if (iv.length !== 12 || authTag.length !== 16) throw new Error("Encrypted value has an invalid format.");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

/** Encrypt a bank account/branch value using the feedback-route format. */
export function encryptBankValue(value: string, key: Buffer): string {
  return encryptValue(value, key);
}

/** Decrypt a bank account/branch value using the feedback-route format. */
export function decryptBankValue(value: string, key: Buffer): string {
  return decryptValue(value, key);
}

/** Encrypt only CSV files which contain corrected bank details. */
export function encryptExportContent(content: string, key: Buffer): string {
  return `${ENCRYPTED_EXPORT_CONTENT_PREFIX}${encryptValue(content, key)}`;
}

export function isEncryptedExportContent(content: string): boolean {
  return content.startsWith(ENCRYPTED_EXPORT_CONTENT_PREFIX);
}

/** Decrypt a retained CSV. Legacy non-sensitive content is not accepted here. */
export function decryptExportContent(content: string, key: Buffer): string {
  if (!isEncryptedExportContent(content)) throw new Error("Export content is not encrypted.");
  return decryptValue(content.slice(ENCRYPTED_EXPORT_CONTENT_PREFIX.length), key);
}