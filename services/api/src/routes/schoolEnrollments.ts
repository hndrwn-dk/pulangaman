import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { REQUEST_TTL_DAYS } from '../services/schoolEnrollment.js';

export const schoolEnrollmentsRouter = Router();
schoolEnrollmentsRouter.use(requireAuth, rateLimit);

/** Open requests and approved schools for the caller's own children. */
schoolEnrollmentsRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }
    const result = await pool.query(
      `SELECT sr.id, sr.child_id AS "childId", u.name AS "childName",
              s.id AS "schoolId", s.name AS "schoolName", s.address AS "schoolAddress",
              sr.grade, sr.status, sr.requested_at AS "requestedAt",
              CASE WHEN sr.status = 'pending'
                   THEN sr.requested_at + $2::int * interval '1 day' END AS "expiresAt"
       FROM school_roster sr
       JOIN parent_children pc ON pc.child_id = sr.child_id AND pc.parent_id = $1
       JOIN users u ON u.id = sr.child_id
       JOIN schools s ON s.id = sr.school_id
       WHERE sr.status = 'approved'
          OR (sr.status = 'pending'
              AND sr.requested_at > now() - $2::int * interval '1 day')
       ORDER BY sr.status DESC, u.name, s.name`,
      [parentId, REQUEST_TTL_DAYS],
    );
    res.json({ enrollments: result.rows });
  } catch (error) {
    next(error);
  }
});

const AUDIT_ACTION = {
  approve: 'school.enrollment_approved',
  decline: 'school.enrollment_declined',
  leave: 'school.enrollment_left',
} as const;

/** The primary parent approves or declines a request, or leaves a school. */
schoolEnrollmentsRouter.post('/:id/:action', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    const { id, action } = z
      .object({ id: z.string().uuid(), action: z.enum(['approve', 'decline', 'leave']) })
      .parse(req.params);
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // The parent link is held first, so an unlink cannot happen halfway. The
      // profile lock then puts decisions about the same child in order.
      const link = await client.query<{ child_id: string }>(
        `SELECT pc.child_id FROM parent_children pc
         WHERE pc.parent_id = $1
           AND pc.child_id = (SELECT child_id FROM school_roster WHERE id = $2)
         FOR SHARE`,
        [parentId, id],
      );
      const childId = link.rows[0]?.child_id;
      if (childId) {
        await client.query(
          `INSERT INTO child_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING`,
          [childId],
        );
        await client.query(`SELECT 1 FROM child_profiles WHERE user_id = $1 FOR UPDATE`, [childId]);
      }
      const entry = childId
        ? await client.query<{ school_id: string }>(
            `SELECT school_id FROM school_roster
             WHERE id = $1
               AND CASE WHEN $2 = 'leave' THEN status = 'approved'
                        ELSE status = 'pending'
                             AND requested_at > now() - $3::int * interval '1 day' END
             FOR UPDATE`,
            [id, action, REQUEST_TTL_DAYS],
          )
        : null;
      const schoolId = entry?.rows[0]?.school_id;
      if (!childId || !schoolId) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'enrollment_not_found' });
        return;
      }

      if (action === 'approve') {
        // One approved school at a time: the new one replaces the old one.
        await client.query(
          `DELETE FROM school_roster WHERE child_id = $1 AND status = 'approved'`,
          [childId],
        );
      }
      await client.query(
        `UPDATE school_roster SET status = $2, decided_at = now() WHERE id = $1`,
        [id, action === 'approve' ? 'approved' : 'declined'],
      );
      if (action !== 'decline') {
        await client.query(`UPDATE child_profiles SET school_id = $2 WHERE user_id = $1`, [
          childId,
          action === 'approve' ? schoolId : null,
        ]);
      }
      await client.query(
        `INSERT INTO audit_events (actor_id, subject_child_id, action, payload)
         VALUES ($1, $2, $3, $4::jsonb)`,
        [parentId, childId, AUDIT_ACTION[action], JSON.stringify({ schoolId })],
      );
      await client.query('COMMIT');
      res.json({ ok: true, childId, schoolId });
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
