import { Router } from 'express';
import { z } from 'zod';
import { isFirebaseConfigured } from '../config.js';
import { pool } from '../db/pool.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { phoneDigits, resolveSessionPhone } from './authIdentity.js';
import {
  allowLegacyChildRecovery,
  isLegacyFirebaseUid,
} from './authRecovery.js';
import { claimPhoneInvites, lockPendingUsers } from './phoneInvites.js';

export const authRouter = Router();

const sessionBodySchema = z.object({
  name: z.string().min(1).max(120),
  phone: z.string().min(8).max(20).optional(),
  email: z.string().email().optional(),
  // school_admin is provisioned by an operator (see README), never requested here.
  role: z.enum(['parent', 'child', 'guardian']).default('parent'),
  /**
   * Optional: recover children from a previous parent account (dev-auth / old phone)
   * after switching to Firebase OTP with a different number.
   */
  recoverFromPhone: z.string().min(8).max(20).optional(),
});

authRouter.post('/session', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const body = sessionBodySchema.parse(req.body);
    const firebaseUid = req.auth!.firebaseUid;
    // Identity phone comes from the verified token. Body phone is only used
    // for dev-auth tokens. Children signing in with a custom token have none.
    const phone = resolveSessionPhone({
      tokenPhone: req.auth?.phone,
      bodyPhone: body.phone,
      firebaseConfigured: isFirebaseConfigured,
    });
    const digits = phoneDigits(phone ?? '');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let userId: string;
      let claimedExisting = false;

      const byUid = await client.query<{ id: string }>(
        `UPDATE users
         SET phone = COALESCE($2, phone),
             email = COALESCE($3, email),
             name = $4,
             updated_at = now()
         WHERE firebase_uid = $1
         RETURNING id`,
        [firebaseUid, phone ?? null, body.email ?? null, body.name],
      );

      if (byUid.rows[0]) {
        userId = byUid.rows[0].id;
      } else if (!phone) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: 'phone_required' });
        return;
      } else {
        // Claim a pending invite placeholder (pending:{…}) onto this Firebase
        // identity. Never rebind a real account by phone digits.
        const [pendingId] = await lockPendingUsers(client, digits);
        if (pendingId) {
          userId = pendingId;
          await client.query(
            `UPDATE users
             SET firebase_uid = $2,
                 phone = $3,
                 email = COALESCE($4, email),
                 name = $5,
                 updated_at = now()
             WHERE id = $1`,
            [userId, firebaseUid, phone, body.email ?? null, body.name],
          );
          claimedExisting = true;
        } else {
          const upsert = await client.query<{ id: string }>(
            `INSERT INTO users (firebase_uid, phone, email, name)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (firebase_uid) DO UPDATE
               SET phone = EXCLUDED.phone,
                   email = COALESCE(EXCLUDED.email, users.email),
                   name = EXCLUDED.name,
                   updated_at = now()
             RETURNING id`,
            [firebaseUid, phone, body.email ?? null, body.name],
          );
          userId = upsert.rows[0].id;
        }
      }
      if (digits) {
        await claimPhoneInvites(client, userId, digits);
      }

      // A child account managed by a parent stays a child account. Roles the
      // account already holds keep working.
      if (body.role !== 'child') {
        const managedChild = await client.query(
          `SELECT 1 FROM parent_children pc
           WHERE pc.child_id = $1
             AND NOT EXISTS (
               SELECT 1 FROM user_roles r WHERE r.user_id = $1 AND r.role = $2::user_role
             )
           LIMIT 1`,
          [userId, body.role],
        );
        if (managedChild.rowCount) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'role_not_allowed' });
          return;
        }
      }

      await client.query(
        `INSERT INTO user_roles (user_id, role)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [userId, body.role],
      );

      if (body.role === 'child') {
        await client.query(
          `INSERT INTO child_profiles (user_id)
           VALUES ($1)
           ON CONFLICT DO NOTHING`,
          [userId],
        );
      }

      if (body.role === 'guardian') {
        await client.query(
          `INSERT INTO guardian_profiles (user_id)
           VALUES ($1)
           ON CONFLICT DO NOTHING`,
          [userId],
        );
      }

      let recoveredChildren = 0;
      if (
        body.role === 'parent' &&
        body.recoverFromPhone &&
        phoneDigits(body.recoverFromPhone) !== digits
      ) {
        const legacyDigits = phoneDigits(body.recoverFromPhone);
        const legacyParent = await client.query<{
          id: string;
          firebase_uid: string;
        }>(
          `SELECT u.id, u.firebase_uid
           FROM users u
           JOIN user_roles r ON r.user_id = u.id AND r.role = 'parent'
           WHERE regexp_replace(u.phone, '\\D', '', 'g') = $1
             AND u.id <> $2
           ORDER BY u.updated_at DESC
           LIMIT 1`,
          [legacyDigits, userId],
        );

        if (
          legacyParent.rowCount &&
          legacyParent.rows[0] &&
          isLegacyFirebaseUid(legacyParent.rows[0].firebase_uid) &&
          allowLegacyChildRecovery({
            actorPhoneDigits: digits,
            recoverFromPhoneDigits: legacyDigits,
            legacyFirebaseUid: legacyParent.rows[0].firebase_uid,
          })
        ) {
          const moved = await client.query(
            `UPDATE parent_children
             SET parent_id = $1
             WHERE parent_id = $2
             RETURNING child_id`,
            [userId, legacyParent.rows[0].id],
          );
          recoveredChildren = moved.rowCount ?? 0;
          // Keep reminder ownership aligned with the recovered parent link.
          await client.query(
            `UPDATE child_reminders
             SET parent_id = $1, updated_at = now()
             WHERE parent_id = $2`,
            [userId, legacyParent.rows[0].id],
          );
          await client.query(
            `INSERT INTO audit_events (actor_id, action, payload)
             VALUES ($1, 'auth.recover_children', $2::jsonb)`,
            [
              userId,
              JSON.stringify({
                fromParentId: legacyParent.rows[0].id,
                fromPhoneDigits: legacyDigits,
                count: recoveredChildren,
              }),
            ],
          );
        }
      }

      await client.query(
        `INSERT INTO audit_events (actor_id, action, payload)
         VALUES ($1, 'auth.session', $2::jsonb)`,
        [
          userId,
          JSON.stringify({
            role: body.role,
            claimedExisting,
            recoveredChildren,
          }),
        ],
      );

      await client.query('COMMIT');

      res.status(201).json({
        userId,
        firebaseUid,
        role: body.role,
        claimedExisting,
        recoveredChildren,
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    next(error);
  }
});
