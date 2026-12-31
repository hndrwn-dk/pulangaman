import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { cancelPanicCascade, startPanicCascade } from '../services/panicCascade.js';
import { broadcastToRoom, childRoom, parentRoom } from '../ws/server.js';

export const panicRouter = Router();

panicRouter.use(requireAuth, rateLimit);

// Sent by older apps when the phone had no position.
const PLACEHOLDER = { lat: -6.2, lng: 106.8 };

const triggerSchema = z
  .object({
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .refine((body) => (body.lat === undefined) === (body.lng === undefined), {
    message: 'lat and lng go together',
  })
  .transform(({ lat, lng }) =>
    lat === undefined ||
    lng === undefined ||
    (lat === PLACEHOLDER.lat && lng === PLACEHOLDER.lng)
      ? null
      : { lat, lng },
  );

/** Child: whether this device still has an active panic alert. */
panicRouter.get('/me/active', async (req: AuthedRequest, res, next) => {
  try {
    const childId = req.auth?.userId;
    if (!childId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    const result = await pool.query<{ id: string; status: string; created_at: Date }>(
      `SELECT id, status, triggered_at AS created_at
       FROM panic_alerts
       WHERE child_id = $1
         AND status IN ('active', 'guardian_notified', 'parent_responded')
       ORDER BY triggered_at DESC
       LIMIT 1`,
      [childId],
    );

    const row = result.rows[0];
    res.json({
      active: row != null && (row.status === 'active' || row.status === 'guardian_notified'),
      waitingParent: row?.status === 'parent_responded',
      resolved: row == null,
      alertId: row?.id ?? null,
      status: row?.status ?? null,
      createdAt: row?.created_at ?? null,
    });
  } catch (error) {
    next(error);
  }
});

/** Active panic alerts for the signed-in parent (HTTP fallback when WS misses). */
panicRouter.get('/active', async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth?.userId;
    if (!userId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    const result = await pool.query<{
      id: string;
      child_id: string;
      status: string;
      created_at: Date;
      lat: number | null;
      lng: number | null;
    }>(
      `SELECT pa.id,
              pa.child_id,
              pa.status,
              pa.triggered_at AS created_at,
              ST_Y(pa.triggered_location::geometry) AS lat,
              ST_X(pa.triggered_location::geometry) AS lng
       FROM panic_alerts pa
       WHERE pa.parent_id = $1
         AND pa.status IN ('active', 'guardian_notified')
       ORDER BY pa.triggered_at DESC
       LIMIT 20`,
      [userId],
    );

    res.json({
      alerts: result.rows.map((row) => ({
        alertId: row.id,
        childId: row.child_id,
        status: row.status,
        createdAt: row.created_at,
        location:
          row.lat != null && row.lng != null
            ? { lat: row.lat, lng: row.lng }
            : null,
      })),
    });
  } catch (error) {
    next(error);
  }
});

panicRouter.post('/trigger', async (req: AuthedRequest, res, next) => {
  try {
    const childId = req.auth?.userId;
    if (!childId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    const location = triggerSchema.parse(req.body ?? {});
    const parent = await pool.query<{ parent_id: string }>(
      `SELECT parent_id FROM parent_children WHERE child_id = $1 LIMIT 1`,
      [childId],
    );
    if (parent.rowCount === 0) {
      res.status(400).json({ error: 'parent_link_required' });
      return;
    }

    const parentId = parent.rows[0].parent_id;
    const client = await pool.connect();
    let alertId: string;
    try {
      await client.query('BEGIN');

      const alert = await client.query<{ id: string }>(
        `INSERT INTO panic_alerts (child_id, parent_id, triggered_location)
         VALUES (
           $1,
           $2,
           ST_SetSRID(ST_MakePoint($3::float8, $4::float8), 4326)::geography
         )
         RETURNING id`,
        [childId, parentId, location?.lng ?? null, location?.lat ?? null],
      );
      alertId = alert.rows[0].id;

      await client.query(
        `INSERT INTO panic_alert_recipients (alert_id, user_id, channel)
         VALUES ($1, $2, 'fcm')
         ON CONFLICT DO NOTHING`,
        [alertId, parentId],
      );

      await client.query(
        `INSERT INTO audit_events (actor_id, subject_child_id, action, payload)
         VALUES ($1, $1, 'panic.triggered', $2::jsonb)`,
        [childId, JSON.stringify({ alertId, parentId })],
      );

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    void startPanicCascade({
      alertId,
      childId,
      parentId,
      location,
    });

    res.status(201).json({
      alertId,
      status: 'active',
      cascade: {
        parentFcmAt: 'immediate',
        parentSmsAtSeconds: 30,
        emergencyContactsAtSeconds: 60,
        guardiansAtSeconds: 60,
      },
    });
  } catch (error) {
    next(error);
  }
});

panicRouter.post('/:id/ack', async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth?.userId;
    const alertId = String(req.params.id);
    if (!userId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    const result = await pool.query<{ id: string; child_id: string; parent_id: string }>(
      `UPDATE panic_alerts
       SET status = 'parent_responded'
       WHERE id = $1 AND parent_id = $2 AND status IN ('active', 'guardian_notified')
       RETURNING id, child_id, parent_id`,
      [alertId, userId],
    );
    if (result.rowCount === 0) {
      res.status(404).json({ error: 'alert_not_found' });
      return;
    }

    cancelPanicCascade(alertId);

    await pool.query(
      `UPDATE panic_alert_recipients
       SET ack_at = now()
       WHERE alert_id = $1 AND user_id = $2`,
      [alertId, userId],
    );

    const row = result.rows[0];
    await pool.query(
      `INSERT INTO audit_events (actor_id, subject_child_id, action, payload)
       VALUES ($1, $2, 'panic.parent_ack', $3::jsonb)`,
      [userId, row.child_id, JSON.stringify({ alertId })],
    );

    const payload = { alertId, childId: row.child_id, status: 'parent_responded' };
    broadcastToRoom(childRoom(row.child_id), 'child:panic_acked', payload);
    broadcastToRoom(parentRoom(row.parent_id), 'child:panic_acked', payload);

    res.json({ alertId, status: 'parent_responded' });
  } catch (error) {
    next(error);
  }
});

panicRouter.post('/:id/resolve', async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth?.userId;
    const alertId = String(req.params.id);
    const notes = z
      .object({ notes: z.string().max(1000).optional() })
      .parse(req.body).notes;

    if (!userId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    const result = await pool.query<{ id: string; child_id: string; parent_id: string }>(
      `UPDATE panic_alerts
       SET status = 'resolved',
           resolved_at = now(),
           resolution_notes = $3
       WHERE id = $1
         AND (parent_id = $2 OR child_id = $2)
         AND status IN ('active', 'parent_responded', 'guardian_notified')
       RETURNING id, child_id, parent_id`,
      [alertId, userId, notes ?? null],
    );
    if (result.rowCount === 0) {
      res.status(404).json({ error: 'alert_not_found' });
      return;
    }

    cancelPanicCascade(alertId);

    const row = result.rows[0];
    await pool.query(
      `INSERT INTO audit_events (actor_id, subject_child_id, action, payload)
       VALUES ($1, $2, 'panic.resolved', $3::jsonb)`,
      [userId, row.child_id, JSON.stringify({ alertId })],
    );

    const payload = { alertId, childId: row.child_id, status: 'resolved' };
    broadcastToRoom(childRoom(row.child_id), 'child:panic_resolved', payload);
    broadcastToRoom(parentRoom(row.parent_id), 'child:panic_resolved', payload);

    res.json({ alertId, status: 'resolved' });
  } catch (error) {
    next(error);
  }
});

/** Guardian ack for an alert they were notified about. */
panicRouter.post('/:id/guardian-ack', async (req: AuthedRequest, res, next) => {
  try {
    const guardianId = req.auth?.userId;
    const alertId = String(req.params.id);
    if (!guardianId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    const recipient = await pool.query(
      `SELECT 1 FROM panic_alert_recipients
       WHERE alert_id = $1 AND user_id = $2`,
      [alertId, guardianId],
    );
    if (recipient.rowCount === 0) {
      res.status(404).json({ error: 'alert_not_found' });
      return;
    }

    await pool.query(
      `UPDATE panic_alert_recipients
       SET ack_at = now()
       WHERE alert_id = $1 AND user_id = $2`,
      [alertId, guardianId],
    );

    await pool.query(
      `INSERT INTO audit_events (actor_id, action, payload)
       VALUES ($1, 'panic.guardian_ack', $2::jsonb)`,
      [guardianId, JSON.stringify({ alertId })],
    );

    res.json({ alertId, acknowledged: true });
  } catch (error) {
    next(error);
  }
});

panicRouter.post('/:id/need-backup', async (req: AuthedRequest, res, next) => {
  try {
    const guardianId = req.auth?.userId;
    const alertId = String(req.params.id);
    const notes = z
      .object({ notes: z.string().max(500).optional() })
      .parse(req.body).notes;

    if (!guardianId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    const recipient = await pool.query(
      `SELECT pa.child_id, pa.parent_id
       FROM panic_alert_recipients par
       JOIN panic_alerts pa ON pa.id = par.alert_id
       WHERE par.alert_id = $1 AND par.user_id = $2
         AND pa.status IN ('active', 'parent_responded', 'guardian_notified')`,
      [alertId, guardianId],
    );
    if (recipient.rowCount === 0) {
      res.status(404).json({ error: 'alert_not_found' });
      return;
    }

    const { child_id: childId, parent_id: parentId } = recipient.rows[0] as {
      child_id: string;
      parent_id: string;
    };

    await pool.query(
      `INSERT INTO audit_events (actor_id, subject_child_id, action, payload)
       VALUES ($1, $2, 'panic.need_backup', $3::jsonb)`,
      [guardianId, childId, JSON.stringify({ alertId, notes: notes ?? null })],
    );

    const { sendFcmToUser } = await import('../services/fcm.js');
    await sendFcmToUser(
      parentId,
      {
        title: 'PulangAman — Butuh bantuan',
        body: 'Wali terpercaya meminta cadangan. Hubungi layanan darurat bila perlu.',
      },
      { type: 'need_backup', alertId, childId },
    );

    res.json({ alertId, needBackup: true });
  } catch (error) {
    next(error);
  }
});
