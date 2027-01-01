import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { verifyIdToken } from '../firebase/admin.js';
import { pool } from '../db/pool.js';

type Client = {
  socket: WebSocket;
  firebaseUid: string;
  userId?: string;
  rooms: Set<string>;
};

const clients = new Set<Client>();

/** Goes up when access is taken away, so a check that overlaps it is repeated. */
let accessRevision = 0;

function send(socket: WebSocket, event: string, payload: unknown) {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify({ event, payload }));
  }
}

export function childRoom(childId: string): string {
  return `child:${childId}`;
}

export function parentRoom(parentId: string): string {
  return `parent:${parentId}`;
}

export function guardianAlertRoom(guardianId: string): string {
  return `guardian:${guardianId}`;
}

async function canSubscribe(client: Client, room: string): Promise<boolean> {
  const { userId, firebaseUid } = client;
  if (!userId) {
    return false;
  }
  // The account may have been deleted, disabled or moved to another device.
  const account = await pool.query(
    `SELECT 1 FROM users WHERE id = $1 AND firebase_uid = $2 AND is_active = true`,
    [userId, firebaseUid],
  );
  if (account.rowCount === 0) {
    return false;
  }

  if (room.startsWith('child:')) {
    const childId = room.slice('child:'.length);
    const parentLink = await pool.query(
      `SELECT 1 FROM parent_children WHERE parent_id = $1 AND child_id = $2`,
      [userId, childId],
    );
    if ((parentLink.rowCount ?? 0) > 0) {
      return true;
    }
    if (childId === userId) {
      return true;
    }
    const guardianLink = await pool.query(
      `SELECT 1 FROM child_approved_guardians
       WHERE guardian_id = $1 AND child_id = $2 AND status = 'active'`,
      [userId, childId],
    );
    return (guardianLink.rowCount ?? 0) > 0;
  }

  if (room.startsWith('parent:')) {
    return room.slice('parent:'.length) === userId;
  }

  if (room.startsWith('guardian:')) {
    const guardianId = room.slice('guardian:'.length);
    return guardianId === userId;
  }

  if (room.startsWith('alert:')) {
    const alertId = room.slice('alert:'.length);
    const access = await pool.query(
      `SELECT 1 FROM panic_alerts pa
       LEFT JOIN panic_alert_recipients par ON par.alert_id = pa.id AND par.user_id = $2
       WHERE pa.id = $1
         AND (
           pa.parent_id = $2
           OR pa.child_id = $2
           OR par.user_id IS NOT NULL
         )`,
      [alertId, userId],
    );
    return (access.rowCount ?? 0) > 0;
  }

  return false;
}

async function subscribe(client: Client, room: string): Promise<boolean> {
  for (;;) {
    const revision = accessRevision;
    if (!(await canSubscribe(client, room))) {
      return false;
    }
    if (revision === accessRevision) {
      client.rooms.add(room);
      return true;
    }
  }
}

/**
 * Re-checks live subscriptions after access to a child, or a user's own
 * account, was taken away. Call it once the change is committed. A failed check
 * drops the subscription; the client can subscribe again.
 */
export async function refreshSubscriptions(...ids: string[]): Promise<void> {
  accessRevision += 1;
  // Request ids and room names keep the caller's letter case; Postgres ignores it.
  const changed = new Set(ids.map((id) => id.toLowerCase()));
  const changedRooms = new Set([...changed].map(childRoom));
  const checks: Array<Promise<void>> = [];
  for (const client of clients) {
    const ownsId = client.userId !== undefined && changed.has(client.userId);
    for (const room of client.rooms) {
      if (!ownsId && !changedRooms.has(room.toLowerCase())) continue;
      checks.push(
        canSubscribe(client, room)
          .catch((error) => {
            console.error('ws_access_check_failed', { error });
            return false;
          })
          .then((allowed) => {
            if (!allowed && client.rooms.delete(room)) {
              send(client.socket, 'unsubscribed', { room });
            }
          }),
      );
    }
  }
  await Promise.all(checks);
}

export function attachWebSocketServer(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

  wss.on('connection', (socket, req) => {
    // ws closes the connection itself after an error.
    socket.on('error', (error) => console.warn('ws_socket_error', error.message));

    // Buffer early frames until auth finishes — clients often subscribe
    // immediately after the WS handshake, before verifyIdToken resolves.
    const earlyMessages: Buffer[] = [];
    let ready = false;
    let client: Client | null = null;

    const onEarlyMessage = (raw: Buffer | ArrayBuffer | Buffer[]) => {
      if (!ready && earlyMessages.length < 20) {
        earlyMessages.push(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer));
      }
    };
    socket.on('message', onEarlyMessage);

    void (async () => {
      try {
        const url = new URL(req.url ?? '', 'http://localhost');
        const token = url.searchParams.get('token');
        if (!token) {
          socket.close(4401, 'missing_token');
          return;
        }

        const verified = await verifyIdToken(token);
        const userResult = await pool.query<{ id: string }>(
          `SELECT id FROM users WHERE firebase_uid = $1 AND is_active = true LIMIT 1`,
          [verified.uid],
        );

        client = {
          socket,
          firebaseUid: verified.uid,
          userId: userResult.rows[0]?.id,
          rooms: new Set(),
        };
        // The peer may have left while the token was being verified.
        if (socket.readyState !== socket.OPEN) {
          return;
        }
        clients.add(client);
        const expiry =
          verified.expiresAt === undefined
            ? undefined
            : setTimeout(
                () => socket.close(4401, 'token_expired'),
                verified.expiresAt - Date.now(),
              );
        socket.on('close', () => {
          clearTimeout(expiry);
          clients.delete(client!);
        });

        const handleMessage = async (raw: Buffer | ArrayBuffer | Buffer[] | string) => {
          try {
            const message = JSON.parse(String(raw)) as {
              action?: string;
              room?: string;
            };

            if (message.action === 'subscribe' && message.room) {
              if (client!.rooms.size >= 20) {
                send(socket, 'error', { error: 'too_many_subscriptions' });
                return;
              }
              if (!(await subscribe(client!, message.room))) {
                send(socket, 'error', { error: 'forbidden_room', room: message.room });
                return;
              }
              send(socket, 'subscribed', { room: message.room });
              return;
            }

            if (message.action === 'unsubscribe' && message.room) {
              client!.rooms.delete(message.room);
              send(socket, 'unsubscribed', { room: message.room });
            }
          } catch {
            send(socket, 'error', { error: 'invalid_message' });
          }
        };

        socket.off('message', onEarlyMessage);
        socket.on('message', (raw) => {
          void handleMessage(raw);
        });
        ready = true;

        for (const buffered of earlyMessages) {
          void handleMessage(buffered);
        }
        earlyMessages.length = 0;

        send(socket, 'connected', {
          firebaseUid: verified.uid,
          userId: client.userId ?? null,
        });
      } catch {
        socket.close(4401, 'invalid_token');
      }
    })();
  });

  return wss;
}

export function broadcastToRoom(room: string, event: string, payload: unknown) {
  for (const client of clients) {
    if (client.rooms.has(room)) {
      send(client.socket, event, payload);
    }
  }
}
