import admin from 'firebase-admin';

type Claims = {
  uid: string;
  phone_number?: string;
  exp: number;
  firebase: { sign_in_provider: string };
};

type CreatedUser = { uid?: string; displayName?: string | null; phoneNumber?: string | null };

/**
 * Replaces the Firebase Admin auth client. Tokens are encoded claims, so a test
 * decides which provider and phone number a caller signed in with.
 */
export function installFakeFirebase() {
  const created: CreatedUser[] = [];
  const auth = {
    verifyIdToken: async (token: string) =>
      JSON.parse(Buffer.from(token, 'base64url').toString()) as Claims,
    getUser: async () => {
      throw new Error('auth/user-not-found');
    },
    createUser: async (request: CreatedUser) => {
      created.push(request);
      return { uid: request.uid };
    },
    createCustomToken: async (uid: string) => `custom:${uid}`,
    deleteUser: async () => undefined,
  };
  // Both live on the prototype, so own properties shadow them.
  Object.defineProperty(admin, 'auth', { value: () => auth });
  Object.defineProperty(admin, 'initializeApp', { value: () => undefined });

  const token = (uid: string, provider: string, phone?: string, ttlSeconds = 3600) =>
    Buffer.from(
      JSON.stringify({
        uid,
        ...(phone ? { phone_number: phone } : {}),
        exp: Math.floor(Date.now() / 1000) + ttlSeconds,
        firebase: { sign_in_provider: provider },
      } satisfies Claims),
    ).toString('base64url');

  return {
    created,
    phoneToken: (uid: string, phone: string, ttlSeconds?: number) =>
      token(uid, 'phone', phone, ttlSeconds),
    customToken: (uid: string, phone?: string) => token(uid, 'custom', phone),
  };
}
