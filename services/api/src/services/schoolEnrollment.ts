import type pg from 'pg';
import { pool } from '../db/pool.js';
import { sendFcmToUser } from './fcm.js';

/** Days a request waits for the parent before it lapses. */
export const REQUEST_TTL_DAYS = 14;
/** Days before a declined school may ask again. */
const DECLINE_COOLDOWN_DAYS = 1;

/** True when the child's parent approved this school. */
export async function isEnrolled(schoolId: string, childId: string): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM school_roster
     WHERE school_id = $1 AND child_id = $2 AND status = 'approved'`,
    [schoolId, childId],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Asks the child's parent to approve the school. Returns the entry id when a
 * new request was opened, and null when nothing needs the parent's attention
 * (already open or decided, or no such child with a parent).
 */
export async function requestEnrollment(params: {
  schoolId: string;
  childId: string;
  grade: number | null;
}): Promise<string | null> {
  const opened = await pool.query<{ id: string }>(
    `INSERT INTO school_roster (school_id, child_id, grade)
     SELECT $1, pc.child_id, $3::int
     FROM parent_children pc
     JOIN user_roles r ON r.user_id = pc.child_id AND r.role = 'child'
     WHERE pc.child_id = $2
     LIMIT 1
     ON CONFLICT (school_id, child_id) DO UPDATE
       SET grade = EXCLUDED.grade, status = 'pending', requested_at = now(), decided_at = NULL
       WHERE (school_roster.status = 'pending'
              AND school_roster.requested_at <= now() - $4::int * interval '1 day')
          OR (school_roster.status = 'declined'
              AND school_roster.decided_at <= now() - $5::int * interval '1 day')
     RETURNING id`,
    [params.schoolId, params.childId, params.grade, REQUEST_TTL_DAYS, DECLINE_COOLDOWN_DAYS],
  );
  if (opened.rows[0]) return opened.rows[0].id;

  await pool.query(
    `UPDATE school_roster SET grade = $3
     WHERE school_id = $1 AND child_id = $2 AND status <> 'declined'`,
    [params.schoolId, params.childId, params.grade],
  );
  return null;
}

/** Tells the child's parents about a new request. Never throws. */
export async function notifyEnrollmentRequest(enrollmentId: string): Promise<void> {
  try {
    const rows = await pool.query<{
      parent_id: string;
      child_id: string;
      child_name: string;
      school_name: string;
    }>(
      `SELECT pc.parent_id, sr.child_id, u.name AS child_name, s.name AS school_name
       FROM school_roster sr
       JOIN parent_children pc ON pc.child_id = sr.child_id
       JOIN users u ON u.id = sr.child_id
       JOIN schools s ON s.id = sr.school_id
       WHERE sr.id = $1`,
      [enrollmentId],
    );
    for (const row of rows.rows) {
      await sendFcmToUser(
        row.parent_id,
        {
          title: 'PulangAman — Permintaan sekolah',
          body: `${row.school_name} ingin menambahkan ${row.child_name}. Buka Lainnya > Sekolah untuk menyetujui atau menolak.`,
        },
        { type: 'school_enrollment', childId: row.child_id, route: 'school_enrollments' },
      );
    }
  } catch (error) {
    console.error('school_enrollment_notify_failed', { enrollmentId, error });
  }
}

/** Ends every enrolment of a child, inside the caller's transaction. */
export async function endEnrollments(client: pg.PoolClient, childId: string): Promise<void> {
  await client.query(`DELETE FROM school_roster WHERE child_id = $1`, [childId]);
  await client.query(`UPDATE child_profiles SET school_id = NULL WHERE user_id = $1`, [childId]);
}
