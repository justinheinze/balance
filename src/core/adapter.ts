// The adapter contract. One module per source, a declared set of
// capabilities, and a small fixed interface. Only modules under
// src/adapters/ implement this or know which platform they talk to.

import type { CanonicalRecord } from "./canonical";

export const CAPABILITIES = [
  "payments", "refunds", "payouts", "fees", "catalog", "customers",
  "bank_transactions", "bookings", "expenses",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** A payload as it arrives from a source, before it is stored. */
export interface RawEventInput {
  source: string; // e.g. "manual", "csv"; lowercase, matches raw_events.source
  externalId: string;
  payload: unknown; // stored unchanged (JSON)
}

/** A stored raw event, as handed to normalize(). */
export interface RawEvent extends RawEventInput {
  id: string;
  businessId: string;
  connectionId: string | null;
  receivedAt: string;
}

export interface BusinessContext {
  businessId: string;
  currency: string;
  timeZone: string; // IANA, e.g. America/Chicago
}

export interface Connection {
  id: string | null; // null for the built-in manual connection
  businessId: string;
  adapterKey: string;
  settings: Record<string, unknown>;
  syncCursor: unknown;
}

export interface NormalizeContext extends BusinessContext {
  connection: Connection;
}

export interface InboundRequest {
  headers: Record<string, string | undefined>;
  body: unknown;
  /** Set by the app after it has authenticated the caller (manual entry). */
  authenticatedUserId?: string;
}

export interface UploadedFile {
  name: string;
  text: string;
}

export interface ConnectResult {
  /** Where to send the user to authorize, for OAuth sources. */
  redirectUrl?: string;
  settings?: Record<string, unknown>;
  credentialsRef?: string;
}

export interface Adapter {
  key: string;
  displayName: string;
  capabilities: readonly Capability[];

  /** Starts authorization and returns what to store on the connection. */
  connect(business: BusinessContext): Promise<ConnectResult>;
  /** Raw events since the cursor, plus the next cursor. Safe to run twice. */
  sync(connection: Connection, cursor: unknown): Promise<{ events: RawEventInput[]; nextCursor: unknown }>;
  /** Verifies the caller and returns raw events. Optional. */
  handleWebhook?(request: InboundRequest, connection: Connection): Promise<RawEventInput[]>;
  /** Turns an uploaded export into raw events. Optional. */
  parseFile?(file: UploadedFile, connection: Connection, business: BusinessContext): Promise<RawEventInput[]>;
  /**
   * Pure and deterministic: the same raw event and context always return the
   * same records. Every record has externalId set.
   */
  normalize(raw: RawEvent, ctx: NormalizeContext): CanonicalRecord[];
  /** Revokes access and deletes credentials. */
  disconnect(connection: Connection): Promise<void>;
}

export class AdapterInputError extends Error {
  constructor(message: string, readonly details?: unknown) {
    super(message);
  }
}
