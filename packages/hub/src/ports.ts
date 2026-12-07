import type { PublicLabels } from "@ngantor/core";

// Durable key-value storage for the office: values are plain JSON-compatible data.
export interface KvStore {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

// A single wake-up timer; `null` cancels it.
export interface Scheduler {
  set(at: number | null): Promise<void>;
}

export type Channel = "public" | "detail";

export interface HubSocket {
  send(text: string): void;
  close(code: number, reason?: string): void;
  // Session expiry (ms, UTC) for detail sockets; null on the public channel.
  readonly exp: number | null;
}

// Sockets the runtime has accepted, grouped by channel. Registration is the runtime's job.
export interface SocketSet {
  list(channel: Channel): Iterable<HubSocket>;
}

export interface OfficeConfig {
  labels: PublicLabels;
  adminUser: string | undefined;
  now?: () => number;
}
