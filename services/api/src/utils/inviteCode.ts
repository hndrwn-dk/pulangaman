import { randomInt } from 'node:crypto';

/** No I, O, 0 or 1: they are easy to mix up. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

/** New code for child + guardian invites. */
export function generateInviteCode(): string {
  return Array.from(
    { length: CODE_LENGTH },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join('');
}

/** Shared invite-code normalization for child + guardian invites. */
export function normalizeInviteCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** True when a normalized invite code has a plausible length. */
export function isValidInviteCodeLength(code: string): boolean {
  return code.length >= 4 && code.length <= 12;
}
