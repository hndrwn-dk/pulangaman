import type { PoolClient } from 'pg';
import { isFirebaseConfigured } from '../config.js';
import { pool } from '../db/pool.js';
import type { AuthedRequest } from '../middleware/auth.js';
import { mayClaimFirebaseUid, phoneDigits } from './authIdentity.js';

/**
 * Guardian invites by phone wait on a `pending:` placeholder user until someone
 * signs in with that number. `users.phone` can hold a number nobody verified,
 * so it never decides who an invite belongs to.
 */

/**
 * Digits of the number the caller signed in with, or null. Dev tokens carry no
 * phone, so without Firebase the stored number is used.
 */
export async function callerPhoneDigits(auth: AuthedRequest['auth']): Promise<string | null> {
  if (auth?.phone) return phoneDigits(auth.phone) || null;
  if (isFirebaseConfigured || !auth?.userId) return null;
  const stored = await pool.query<{ phone: string }>(`SELECT phone FROM users WHERE id = $1`, [
    auth.userId,
  ]);
  return phoneDigits(stored.rows[0]?.phone ?? '') || null;
}

/** Locks and returns the placeholder users waiting on a number, oldest first. */
export async function lockPendingUsers(client: PoolClient, digits: string): Promise<string[]> {
  const pending = await client.query<{ id: string; firebase_uid: string }>(
    `SELECT id, firebase_uid FROM users
     WHERE regexp_replace(phone, '\\D', '', 'g') = $1
       AND firebase_uid LIKE 'pending:%'
     ORDER BY created_at, id
     FOR UPDATE`,
    [digits],
  );
  return pending.rows
    .filter((row) => mayClaimFirebaseUid(row.firebase_uid))
    .map((row) => row.id);
}

/**
 * Moves open invites from placeholders to an existing account and removes the
 * placeholders. Links that are already active stay as they are, and an invite
 * does not reopen a link that ended after the invite was sent.
 */
export async function claimPhoneInvites(
  client: PoolClient,
  userId: string,
  digits: string,
): Promise<void> {
  const pendingIds = await lockPendingUsers(client, digits);
  if (pendingIds.length === 0) return;

  await client.query(
    `INSERT INTO child_approved_guardians
       (child_id, guardian_id, approved_by_parent_id, status, access_level, updated_at)
     SELECT DISTINCT ON (child_id)
            child_id, $1::uuid, approved_by_parent_id, 'invited'::approval_status, access_level,
            updated_at
     FROM child_approved_guardians
     WHERE guardian_id = ANY($2::uuid[]) AND status = 'invited' AND child_id <> $1::uuid
     ORDER BY child_id, updated_at DESC
     ON CONFLICT (child_id, guardian_id) DO UPDATE
       SET status = 'invited',
           approved_by_parent_id = EXCLUDED.approved_by_parent_id,
           access_level = EXCLUDED.access_level,
           updated_at = now()
       WHERE child_approved_guardians.status = 'invited'
          OR (child_approved_guardians.status = 'revoked'
              AND child_approved_guardians.updated_at < EXCLUDED.updated_at)`,
    [userId, pendingIds],
  );
  await client.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [pendingIds]);
}

export type EndedGuardianLink = {
  child_id: string;
  guardian_id: string;
  status: string;
  access_level: string;
};

/**
 * Ends a guardian's open link to a child, together with invites for that child
 * still waiting on the guardian's number. Returns null when no link was open.
 */
export async function endGuardianLink(
  childId: string,
  guardianId: string,
): Promise<EndedGuardianLink | null> {
  const result = await pool.query<EndedGuardianLink>(
    `WITH ended AS (
       UPDATE child_approved_guardians
       SET status = 'revoked', updated_at = now()
       WHERE child_id = $1 AND guardian_id = $2 AND status IN ('invited', 'active')
       RETURNING child_id, guardian_id, status, access_level
     ), waiting AS (
       UPDATE child_approved_guardians cag
       SET status = 'revoked', updated_at = now()
       FROM ended
       JOIN users g ON g.id = ended.guardian_id
       JOIN users p
         ON p.id <> g.id
        AND p.firebase_uid LIKE 'pending:%'
        AND regexp_replace(p.phone, '\\D', '', 'g') = regexp_replace(g.phone, '\\D', '', 'g')
       WHERE cag.child_id = ended.child_id AND cag.guardian_id = p.id AND cag.status = 'invited'
     )
     SELECT child_id, guardian_id, status, access_level FROM ended`,
    [childId, guardianId],
  );
  return result.rows[0] ?? null;
}
