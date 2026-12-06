import { ServerEvent, WS_PATH, WsCloseCode, type ClientEvent } from '@chat/shared';

export type RealtimeStatus = 'connecting' | 'open' | 'closed';

export interface RealtimeHandlers {
  onEvent?: (event: ServerEvent) => void;
  onStatus?: (status: RealtimeStatus) => void;
  /** The server ended this session (signed out elsewhere, revoked); `reason` says why. */
  onSessionEnded?: (reason: string) => void;
}

const MIN_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 15_000;

/**
 * One WebSocket per tab, authenticated by the session cookie. It reconnects
 * with exponential backoff, except after SessionEnded.
 */
export class RealtimeClient {
  private socket: WebSocket | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private backoff = MIN_BACKOFF_MS;
  private stopped = false;

  constructor(private readonly handlers: RealtimeHandlers) {}

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.socket?.close(1000, 'client_stop');
    this.socket = null;
  }

  /** Returns false if the socket isn't open (the event is dropped). */
  send(event: ClientEvent): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(event));
    return true;
  }

  private open(): void {
    const url = new URL(WS_PATH, window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    this.socket = socket;
    this.handlers.onStatus?.('connecting');

    socket.onopen = () => {
      this.backoff = MIN_BACKOFF_MS;
      this.handlers.onStatus?.('open');
    };

    socket.onmessage = (msg) => {
      const parsed = ServerEvent.safeParse(JSON.parse(String(msg.data)));
      if (parsed.success) this.handlers.onEvent?.(parsed.data);
      else console.warn('Unknown server event', msg.data);
    };

    socket.onclose = (e) => {
      if (this.socket !== socket) return; // superseded by stop() or a newer socket
      this.socket = null;
      this.handlers.onStatus?.('closed');
      if (e.code === WsCloseCode.SessionEnded) {
        this.stopped = true;
        this.handlers.onSessionEnded?.(e.reason);
        return;
      }
      if (this.stopped) return;
      this.retryTimer = setTimeout(() => this.open(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    };
  }
}
