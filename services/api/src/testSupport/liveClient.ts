import { WebSocket } from 'ws';

type Frame = { event: string; payload: { room?: string; [key: string]: unknown } };

/** A WebSocket client that records the frames it receives. */
export class LiveClient {
  readonly frames: Frame[] = [];
  readonly closed: Promise<number>;
  private readonly waiters = new Set<() => void>();

  constructor(private readonly socket: WebSocket) {
    socket.on('message', (raw) => {
      this.frames.push(JSON.parse(String(raw)) as Frame);
      for (const wake of this.waiters) wake();
    });
    this.closed = new Promise((resolve) => socket.on('close', (code) => resolve(code)));
  }

  waitFor(match: (frame: Frame) => boolean): Promise<Frame> {
    return new Promise((resolve) => {
      const check = () => {
        const found = this.frames.find(match);
        if (!found) return;
        this.waiters.delete(check);
        resolve(found);
      };
      this.waiters.add(check);
      check();
    });
  }

  ask(roomName: string): Promise<Frame> {
    this.socket.send(JSON.stringify({ action: 'subscribe', room: roomName }));
    return this.waitFor(
      (f) => (f.event === 'subscribed' || f.event === 'error') && f.payload.room === roomName,
    );
  }

  /** True when a broadcast to the room reaches this client. */
  async receives(roomName: string): Promise<boolean> {
    const { broadcastToRoom } = await import('../ws/server.js');
    const probe = `probe-${Math.random()}`;
    broadcastToRoom(roomName, probe, {});
    // Frames arrive in order, so this answer comes after any probe.
    const fence = `fence-${Math.random()}`;
    await this.ask(fence);
    return this.frames.some((f) => f.event === probe);
  }
}

/** Opens clients against the test server and closes them together. */
export function liveClients(wsUrl: (token: string) => string) {
  const open: WebSocket[] = [];
  return {
    async connect(token: string): Promise<LiveClient> {
      const socket = new WebSocket(wsUrl(token));
      open.push(socket);
      const client = new LiveClient(socket);
      await client.waitFor((f) => f.event === 'connected');
      return client;
    },
    closeAll(): void {
      for (const socket of open.splice(0)) socket.terminate();
    },
  };
}
