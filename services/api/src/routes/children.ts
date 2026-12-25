import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { childLocationKey, deleteChildLocationCache, getRedis } from '../redis/client.js';
import { config } from '../config.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import {
  canViewChild,
  hasRole,
  isParentOfChild,
  listViewableChildren,
} from '../middleware/roles.js';
import { createChildCustomToken, ensureFirebaseUser } from '../firebase/admin.js';
import {
  buildActivityTimeline,
  jakartaDayBounds,
  todayJakartaDay,
  type ActivityPoint,
  type ActivityZone,
} from '../services/activityTimeline.js';
import { endEnrollments } from '../services/schoolEnrollment.js';
import {
  announceCancelled,
  cancelTripsOnUnlink,
  type TripRow,
} from '../services/tripService.js';
import { refreshSubscriptions } from '../ws/server.js';
import { mintChildFirebaseUid } from './childIdentity.js';

export const childrenRouter = Router();

childrenRouter.use(requireAuth, rateLimit);

const createChildSchema = z.object({
  name: z.string().min(1).max(120),
  phone: z.string().min(8).max(20),
  grade: z.number().int().min(1).max(12).optional(),
  // Client-supplied firebaseUid is intentionally ignored (identity hijack vector).
});

const emergencyContactSchema = z.object({
  name: z.string().min(1).max(120),
  phone: z.string().min(8).max(20),
  priority: z.number().int().min(1).max(20).default(1),
});

function resolveBatteryAlert(input: {
  batteryLevel: number | null;
  batteryCharging: boolean;
  ageSeconds: number | null;
  isStale: boolean;
}): 'none' | 'low' | 'dead' | 'stale' {
  const { batteryLevel, batteryCharging, ageSeconds, isStale } = input;
  if (batteryLevel !== null && batteryLevel <= 2 && !batteryCharging) return 'dead';
  if (batteryLevel !== null && batteryLevel <= 15 && !batteryCharging) return 'low';
  if (
    isStale &&
    ageSeconds !== null &&
    ageSeconds > config.STALE_LOCATION_SECONDS * 2
  ) {
    return 'stale';
  }
  return 'none';
}

childrenRouter.post('/', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    const body = createChildSchema.parse(req.body);

    if (!(await hasRole(parentId, ['parent']))) {
      res.status(403).json({ error: 'parent_role_required' });
      return;
    }

    let childId: string;
    let firebaseUid: string;
    let responseName = body.name;
    let httpStatus: 200 | 201 = 201;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // If parent already created this phone, return existing link + fresh custom token
      // for the child's real server-minted UID (never a client-supplied one).
      const existing = await client.query<{ id: string; firebase_uid: string; name: string }>(
        `SELECT u.id, u.firebase_uid, u.name
         FROM users u
         JOIN parent_children pc ON pc.child_id = u.id
         WHERE pc.parent_id = $1 AND u.phone = $2
         LIMIT 1
         FOR UPDATE`,
        [parentId, body.phone],
      );
      if (existing.rowCount && existing.rows[0]) {
        childId = existing.rows[0].id;
        firebaseUid = existing.rows[0].firebase_uid;
        responseName = body.name;
        httpStatus = 200;
        await client.query('COMMIT');
      } else {
        // Always mint an unguessable server UID. Never upsert on firebase_uid —
        // ON CONFLICT DO UPDATE previously let clients overwrite foreign users.
        firebaseUid = mintChildFirebaseUid();
        let child;
        try {
          child = await client.query<{ id: string }>(
            `INSERT INTO users (firebase_uid, phone, name)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [firebaseUid, body.phone, body.name],
          );
        } catch (insertError) {
          await client.query('ROLLBACK');
          // Unique firebase_uid collision — refuse rather than claim a foreign row.
          const code =
            insertError && typeof insertError === 'object' && 'code' in insertError
              ? String((insertError as { code?: string }).code)
              : '';
          if (code === '23505') {
            res.status(409).json({ error: 'child_uid_collision' });
            return;
          }
          throw insertError;
        }
        childId = child.rows[0].id;

        await client.query(
          `INSERT INTO user_roles (user_id, role) VALUES ($1, 'child')
           ON CONFLICT DO NOTHING`,
          [childId],
        );
        await client.query(
          `INSERT INTO child_profiles (user_id, grade) VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET grade = COALESCE(EXCLUDED.grade, child_profiles.grade)`,
          [childId, body.grade ?? null],
        );
        await client.query(
          `INSERT INTO parent_children (parent_id, child_id) VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [parentId, childId],
        );
        await client.query(
          `INSERT INTO audit_events (actor_id, subject_child_id, action, payload)
           VALUES ($1, $2, 'child.created', '{}'::jsonb)`,
          [parentId, childId],
        );

        await client.query('COMMIT');
      }
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    await ensureFirebaseUser({
      uid: firebaseUid,
      displayName: responseName,
    });
    const tokenResult = await createChildCustomToken(firebaseUid);

    res.status(httpStatus).json({
      id: childId,
      name: responseName,
      firebaseUid,
      customToken: tokenResult.customToken,
    });
  } catch (error) {
    next(error);
  }
});

childrenRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    const children = await listViewableChildren(parentId);
    res.json({ children });
  } catch (error) {
    next(error);
  }
});

childrenRouter.get('/:id/location/history', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    const childId = String(req.params.id);
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    if (!(await canViewChild(parentId, childId))) {
      res.status(404).json({ error: 'child_not_found' });
      return;
    }

    const minutesRaw = Number(req.query.minutes ?? 60);
    const minutes = Number.isFinite(minutesRaw)
      ? Math.min(360, Math.max(5, Math.floor(minutesRaw)))
      : 60;

    const result = await pool.query<{
      lat: number;
      lng: number;
      recorded_at: Date;
      accuracy_m: number | null;
      source: string;
    }>(
      `SELECT
         ST_Y(location::geometry) AS lat,
         ST_X(location::geometry) AS lng,
         recorded_at,
         accuracy_m,
         source
       FROM location_history
       WHERE child_id = $1
         AND recorded_at > now() - ($2 * interval '1 minute')
       ORDER BY recorded_at ASC
       LIMIT 2000`,
      [childId, minutes],
    );

    res.json({
      childId,
      minutes,
      points: result.rows.map((row) => ({
        lat: row.lat,
        lng: row.lng,
        recordedAt: row.recorded_at,
        accuracyM: row.accuracy_m,
        source: row.source,
      })),
    });
  } catch (error) {
    next(error);
  }
});

childrenRouter.get('/:id/activity', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    const childId = String(req.params.id);
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    if (!(await canViewChild(parentId, childId))) {
      res.status(404).json({ error: 'child_not_found' });
      return;
    }

    const dayRaw = typeof req.query.day === 'string' ? req.query.day : todayJakartaDay();
    let bounds: { start: Date; end: Date };
    try {
      bounds = jakartaDayBounds(dayRaw);
    } catch {
      res.status(400).json({ error: 'invalid_day' });
      return;
    }

    const [pointsResult, zonesResult] = await Promise.all([
      pool.query<{
        lat: number;
        lng: number;
        recorded_at: Date;
        accuracy_m: number | null;
      }>(
        `SELECT
           ST_Y(location::geometry) AS lat,
           ST_X(location::geometry) AS lng,
           recorded_at,
           accuracy_m
         FROM location_history
         WHERE child_id = $1
           AND recorded_at >= $2
           AND recorded_at <= $3
         ORDER BY recorded_at ASC
         LIMIT 5000`,
        [childId, bounds.start.toISOString(), bounds.end.toISOString()],
      ),
      pool.query<{
        id: string;
        type: string;
        name: string | null;
        lat: number;
        lng: number;
        radius_m: number;
      }>(
        `SELECT
           id,
           type,
           name,
           ST_Y(center::geometry) AS lat,
           ST_X(center::geometry) AS lng,
           radius_m
         FROM zones
         WHERE child_id = $1`,
        [childId],
      ),
    ]);

    const points: ActivityPoint[] = pointsResult.rows.map((row) => ({
      lat: row.lat,
      lng: row.lng,
      recordedAt: row.recorded_at,
      accuracyM: row.accuracy_m,
    }));
    const zones: ActivityZone[] = zonesResult.rows.map((row) => ({
      id: row.id,
      type: row.type,
      name: row.name,
      lat: row.lat,
      lng: row.lng,
      radiusM: row.radius_m,
    }));

    const timeline = buildActivityTimeline({ points, zones });
    res.json({
      childId,
      day: dayRaw,
      summary: timeline.summary,
      events: timeline.events,
    });
  } catch (error) {
    next(error);
  }
});

childrenRouter.get('/:id/location', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    const childId = String(req.params.id);
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }

    if (!(await canViewChild(parentId, childId))) {
      res.status(404).json({ error: 'child_not_found' });
      return;
    }

    const redis = getRedis();
    if (redis.status !== 'ready') {
      await redis.connect();
    }
    const cached = await redis.get(childLocationKey(childId));
    if (!cached) {
      const last = await pool.query<{
        lat: number;
        lng: number;
        recorded_at: Date;
        accuracy_m: number | null;
      }>(
        `SELECT
           ST_Y(location::geometry) AS lat,
           ST_X(location::geometry) AS lng,
           recorded_at,
           accuracy_m
         FROM location_history
         WHERE child_id = $1
         ORDER BY recorded_at DESC
         LIMIT 1`,
        [childId],
      );
      if (last.rowCount && last.rows[0]) {
        const row = last.rows[0];
        const recordedAt = row.recorded_at.toISOString();
        const profile = await pool.query<{
          last_battery_level: number | null;
          last_battery_charging: boolean | null;
        }>(
          `SELECT last_battery_level, last_battery_charging
           FROM child_profiles WHERE user_id = $1`,
          [childId],
        );
        const batteryLevel =
          typeof profile.rows[0]?.last_battery_level === 'number'
            ? profile.rows[0].last_battery_level
            : null;
        const batteryCharging = profile.rows[0]?.last_battery_charging === true;
        const location = {
          childId,
          lat: row.lat,
          lng: row.lng,
          accuracyM: row.accuracy_m,
          recordedAt,
          timestamp: recordedAt,
          accuracy: row.accuracy_m,
          batteryLevel,
          batteryCharging,
        };
        const ageSeconds = Math.floor(
          (Date.now() - row.recorded_at.getTime()) / 1000,
        );
        // Re-warm Redis so subsequent polls are cheap.
        await redis.set(
          childLocationKey(childId),
          JSON.stringify(location),
          'EX',
          config.LOCATION_TTL_SECONDS,
        );
        const batteryAlert = resolveBatteryAlert({
          batteryLevel,
          batteryCharging,
          ageSeconds,
          isStale: true,
        });
        res.json({
          childId,
          location,
          ttlSeconds: config.LOCATION_TTL_SECONDS,
          ageSeconds,
          isStale: true,
          staleAfterSeconds: config.STALE_LOCATION_SECONDS,
          batteryLevel,
          batteryCharging,
          batteryAlert,
          fromHistory: true,
        });
        return;
      }

      const profile = await pool.query<{ last_seen_at: Date | null }>(
        `SELECT last_seen_at FROM child_profiles WHERE user_id = $1`,
        [childId],
      );
      res.status(404).json({
        error: 'location_unavailable',
        isStale: true,
        lastSeenAt: profile.rows[0]?.last_seen_at ?? null,
      });
      return;
    }

    const location = JSON.parse(cached) as {
      lat: number;
      lng: number;
      recordedAt?: string;
      accuracyM?: number | null;
      batteryLevel?: number | null;
      batteryCharging?: boolean | null;
    };
    const recordedAt = location.recordedAt ? new Date(location.recordedAt).getTime() : 0;
    const ageSeconds = recordedAt ? Math.floor((Date.now() - recordedAt) / 1000) : null;
    const isStale =
      ageSeconds === null || ageSeconds > config.STALE_LOCATION_SECONDS;

    let batteryLevel =
      typeof location.batteryLevel === 'number' ? location.batteryLevel : null;
    let batteryCharging = location.batteryCharging === true;
    if (batteryLevel === null) {
      const profile = await pool.query<{
        last_battery_level: number | null;
        last_battery_charging: boolean | null;
      }>(
        `SELECT last_battery_level, last_battery_charging
         FROM child_profiles WHERE user_id = $1`,
        [childId],
      );
      if (typeof profile.rows[0]?.last_battery_level === 'number') {
        batteryLevel = profile.rows[0].last_battery_level;
        batteryCharging = profile.rows[0].last_battery_charging === true;
        location.batteryLevel = batteryLevel;
        location.batteryCharging = batteryCharging;
      }
    }

    const batteryAlert = resolveBatteryAlert({
      batteryLevel,
      batteryCharging,
      ageSeconds,
      isStale,
    });

    res.json({
      childId,
      location,
      ttlSeconds: config.LOCATION_TTL_SECONDS,
      ageSeconds,
      isStale,
      staleAfterSeconds: config.STALE_LOCATION_SECONDS,
      batteryLevel,
      batteryCharging,
      batteryAlert,
    });
  } catch (error) {
    next(error);
  }
});

childrenRouter.delete('/:id/data', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    const childId = String(req.params.id);
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }
    if (!(await isParentOfChild(parentId, childId))) {
      res.status(404).json({ error: 'child_not_found' });
      return;
    }

    const uidRow = await pool.query<{ firebase_uid: string }>(
      `SELECT firebase_uid FROM users WHERE id = $1`,
      [childId],
    );

    await pool.query(
      `INSERT INTO audit_events (actor_id, subject_child_id, action, payload)
       VALUES ($1, $2, 'child.data_deleted', '{}'::jsonb)`,
      [parentId, childId],
    );
    await pool.query('DELETE FROM users WHERE id = $1', [childId]);
    await refreshSubscriptions(childId);
    await deleteChildLocationCache(childId);

    if (uidRow.rows[0]) {
      const { deleteFirebaseUser } = await import('../firebase/admin.js');
      await deleteFirebaseUser(uidRow.rows[0].firebase_uid);
    }

    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

childrenRouter.delete('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    const childId = String(req.params.id);
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }
    if (!(await isParentOfChild(parentId, childId))) {
      res.status(404).json({ error: 'child_not_found' });
      return;
    }

    let cancelledTrips: TripRow[];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Codes first: redeeming locks the code, then the parent link.
      await client.query(
        `UPDATE guardian_invites SET status = 'revoked'
         WHERE child_id = $1 AND status = 'pending'`,
        [childId],
      );
      await client.query(
        `DELETE FROM parent_children WHERE parent_id = $1 AND child_id = $2`,
        [parentId, childId],
      );
      cancelledTrips = await cancelTripsOnUnlink(client, parentId, childId);
      await client.query(
        `UPDATE child_approved_guardians
         SET status = 'revoked', updated_at = now()
         WHERE child_id = $1 AND status IN ('invited', 'active')`,
        [childId],
      );
      await endEnrollments(client, childId);
      await client.query(
        `INSERT INTO audit_events (actor_id, subject_child_id, action, payload)
         VALUES ($1, $2, 'child.unlinked', '{}'::jsonb)`,
        [parentId, childId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    await refreshSubscriptions(childId);
    for (const trip of cancelledTrips) {
      await announceCancelled(trip);
    }

    res.json({ ok: true, childId });
  } catch (error) {
    next(error);
  }
});

childrenRouter.post('/:id/emergency-contacts', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    const childId = String(req.params.id);
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }
    if (!(await isParentOfChild(parentId, childId))) {
      res.status(404).json({ error: 'child_not_found' });
      return;
    }

    const body = emergencyContactSchema.parse(req.body);
    const result = await pool.query<{ id: string }>(
      `INSERT INTO emergency_contacts (child_id, name, phone, priority)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [childId, body.name, body.phone, body.priority],
    );

    await pool.query(
      `INSERT INTO audit_events (actor_id, subject_child_id, action, payload)
       VALUES ($1, $2, 'emergency_contact.created', $3::jsonb)`,
      [parentId, childId, JSON.stringify({ contactId: result.rows[0].id })],
    );

    res.status(201).json({ id: result.rows[0].id });
  } catch (error) {
    next(error);
  }
});

childrenRouter.get('/:id/emergency-contacts', async (req: AuthedRequest, res, next) => {
  try {
    const parentId = req.auth?.userId;
    const childId = String(req.params.id);
    if (!parentId) {
      res.status(403).json({ error: 'user_profile_required' });
      return;
    }
    if (!(await isParentOfChild(parentId, childId))) {
      res.status(404).json({ error: 'child_not_found' });
      return;
    }

    const result = await pool.query(
      `SELECT id, name, phone, priority
       FROM emergency_contacts
       WHERE child_id = $1
       ORDER BY priority ASC`,
      [childId],
    );
    res.json({ contacts: result.rows });
  } catch (error) {
    next(error);
  }
});
