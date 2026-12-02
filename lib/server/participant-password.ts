import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const KEY_LENGTH = 32;
const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** A paste-friendly temporary password without ambiguous 0/O/1/I characters. */
export function generateParticipantPassword(length = 12): string {
  const bytes = randomBytes(length);
  let password = "";
  for (const byte of bytes) password += PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length];
  return password;
}

export function hashParticipantPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, KEY_LENGTH).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyParticipantPassword(password: string, stored: string): boolean {
  const [scheme, salt, encoded] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !encoded) return false;
  try {
    const expected = Buffer.from(encoded, "hex");
    const supplied = scryptSync(password, salt, expected.length);
    return expected.length === supplied.length && timingSafeEqual(expected, supplied);
  } catch {
    return false;
  }
}

// A missing team or an unissued credential still performs one scrypt operation,
// reducing account-enumeration timing differences at the login boundary.
const DUMMY_PASSWORD_HASH = hashParticipantPassword("not-a-real-participant-password");

export function verifyParticipantPasswordOrDummy(password: string, stored?: string | null): boolean {
  return verifyParticipantPassword(password, stored || DUMMY_PASSWORD_HASH);
}

export function generatePasswordResetToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashPasswordResetToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
