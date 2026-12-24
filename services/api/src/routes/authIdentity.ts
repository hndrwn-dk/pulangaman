/**
 * Session identity helpers — phone from the verified Firebase token is the
 * source of truth; client-supplied digits must never rebind a real account.
 */

/** Digits only, strip leading 0 after country assumption handled by caller. */
export function phoneDigits(raw: string): string {
  return raw.replace(/\D/g, '');
}

/** Token phone; the body phone counts only for dev-auth, without Firebase. */
export function resolveSessionPhone(input: {
  tokenPhone?: string;
  bodyPhone?: string;
  firebaseConfigured: boolean;
}): string | undefined {
  const token = input.tokenPhone?.trim();
  if (token) return token;
  if (input.firebaseConfigured) return undefined;
  const body = input.bodyPhone?.trim();
  if (body) return body;
  return undefined;
}

/** Only `pending:{phone}` placeholders may be claimed onto a real Firebase UID. */
export function mayClaimFirebaseUid(existingUid: string): boolean {
  return existingUid.startsWith('pending:');
}
