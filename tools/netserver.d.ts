/** Types of `idev-engine/server` (tools/netserver.mjs). Runs in Node. */
import type { Transport } from '../dist-lib/types/net/transport';

export interface RelayOptions {
  /** Default 8787; 0 picks a free one. */
  port?: number;
  /** Per room (relay 16, game server 200). */
  maxPlayers?: number;
  maxRooms?: number;
  /** Largest message in bytes. */
  maxMessage?: number;
  log?: (line: string) => void;
  /** A player's own stable id for their token, or null to refuse. */
  authenticate?: (token: string, room: string) => string | null | Promise<string | null>;
  /** For tests: one-way delay in ms, and the share of messages (0..1) that wait for a resend. */
  latency?: number;
  loss?: number;
}

export interface RunningServer {
  port: number;
  rooms(): { name: string; players: number }[];
  close(): Promise<void>;
}

/** A relay: a player's browser is the host of each room. */
export function startRelay(options?: RelayOptions): Promise<RunningServer>;

/** A dedicated game server: `game` is called when a room is first joined; make its entities and a host `NetSession` on `transport`. */
export function startGameServer(options: RelayOptions & { game: (room: string, transport: Transport) => void }): Promise<RunningServer>;

/** JSON on disk, replaced without ever leaving half a file. */
export function fileStore(path: string): { load<T = unknown>(fallback: T): T; save(value: unknown): void };
