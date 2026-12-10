// The adapter contract. One module per source, a declared set of
// capabilities, and a small fixed interface. Only modules under
// src/adapters/ implement this or know which platform they talk to.

import type { CanonicalRecord } from "./canonical";

export const CAPABILITIES = [
  "payments", "refunds", "payouts", "fees", "catalog", "customers",
  "bank_transactions", "bookings", "expenses",
  // Gift card loads and redemptions linked to the card they belong to, so
  // card-by-card balances stay right without hand entry.
  "gift_cards",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** A payload as it arrives from a source, before it is stored. */
export interface RawEventInput {
  source: string; // e.g. "manual", "csv"; lowercase, matches raw_events.source
  externalId: string;
  payload: unknown; // stored unchanged (JSON)
  /**
   * External ids (same source) that, when any is already stored for the
   * business, mean this event is skipped. For feeds that must never replace
   * what the owner brought in by hand (an estimated month after a real one).
   * Not stored.
   */
  skipIfStored?: readonly string[];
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
  /**
   * Decrypted credentials, present only server-side while syncing or
   * disconnecting. Never stored on this object anywhere else, never logged,
   * never sent to the browser.
   */
  credentials?: unknown;
}

export interface NormalizeContext extends BusinessContext {
  connection: Connection;
}

export interface InboundRequest {
  headers: Record<string, string | undefined>;
  body: unknown;
  /** The exact body bytes as text, for signature checks. */
  rawBody?: string;
  /** The full URL the request was sent to, for signature checks. */
  url?: string;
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
  /**
   * Short-lived values the adapter needs to finish connecting (for example a
   * one-time link token). Encrypted and stored like credentials.
   */
  pending?: unknown;
}

/** What connect() is given for sources that send the user away to authorize. */
export interface ConnectOptions {
  /** The app's callback URL; the adapter sends the user back here. */
  redirectUri: string;
  /** Opaque value the adapter must hand back unchanged (CSRF protection). */
  state: string;
  /** Where the source should send change notifications, if it supports them. */
  webhookUrl?: string;
  /**
   * For sources with setup.signIn: the keys the owner made at the source (an
   * app of their own there), already trimmed and checked for length. Keep
   * them in pending; finishConnect needs them to trade the code for tokens.
   */
  keys?: Record<string, string>;
}

/** An account at the source (for example one bank account), to create in the ledger. */
export interface SourceAccount {
  externalId: string;
  nickname: string;
  type: "checking" | "savings" | "credit_card" | "other";
  /** Last four digits only, as the source provides them. Never a full number. */
  lastFour?: string;
}

export interface FinishConnectResult {
  credentials: unknown;
  /** The source's opaque id for the connected account, used to route webhooks. */
  externalAccountRef: string;
  displayName?: string;
  settings?: Record<string, unknown>;
  /** Accounts to create in the ledger; their ids are saved in settings.accountMap. */
  accounts?: SourceAccount[];
}

export interface SyncResult {
  events: RawEventInput[];
  nextCursor: unknown;
  /** Replacement credentials, when the source rotated them (token refresh). */
  credentials?: unknown;
}

export interface WebhookResult {
  /** The source account the notification is about (matches externalAccountRef). */
  externalAccountRef: string;
  /** Raw events carried in the notification, if any. */
  events: RawEventInput[];
  /** True when the app should run a sync for that connection now. */
  syncNow: boolean;
}

/** How a source is offered in onboarding and on the connections screen. */
export interface SourceSetup {
  /** What job the source does for the business. */
  // app_store: sells on the business's behalf and pays out monthly, net of
  // its commission and the tax it collected. reseller: a merchant of record
  // on the business's own site, which does the same per payout. marketplace:
  // an online marketplace the business sells on (it collects, keeps a fee,
  // pays the sales tax and pays out), or one that pays it royalties.
  kind: "card_processor" | "booking_platform" | "bank_feed" | "app_store" | "reseller" | "marketplace";
  /** One sentence shown under the name. */
  description: string;
  /** Environment variables the server needs before this source can be connected. */
  requiredEnv: readonly string[];
  /**
   * For sources connected with keys the owner makes at the source (no sign-in
   * page): the fields to ask for. The values go to connectWithKeys and are
   * stored encrypted like any other credentials.
   */
  keyFields?: readonly KeyField[];
  /**
   * With keyFields: the keys are the owner's own app at the source, and after
   * entering them the owner signs in there to let that app read their
   * account. The keys go to connect() and the sign-in comes back to
   * finishConnect(), as for any sign-in. The page shows the address the
   * source must send the owner back to.
   */
  signIn?: boolean;
}

export interface KeyField {
  name: string;
  label: string;
  hint?: string;
  /** Hidden as it's typed, and never shown again. */
  secret?: boolean;
  /** A pasted file, such as a private key. */
  multiline?: boolean;
}

/** A program whose files an adapter can bring in, offered in onboarding. */
export interface HistoryProgram {
  key: string;
  label: string;
  /** Plain steps for getting the files out of that program. */
  howToExport: string;
}

/**
 * Declared by adapters that read records from older bookkeeping or personal
 * finance programs. Their parseFile payloads are HistoryEntry objects (see
 * history.ts), so the import screen can list accounts and categories without
 * knowing the file format.
 */
export interface HistorySetup {
  programs: readonly HistoryProgram[];
  /** File extensions accepted, e.g. [".qif", ".ofx"]. */
  fileTypes: readonly string[];
}

/**
 * Declared by adapters that read a store's monthly financial reports (an app
 * store that sells for the business and pays out once a month). Several
 * files make up one month, so they come in together through parseFiles.
 */
export interface StoreReportSetup {
  /** The job the reports are for: an app store (the default), a reseller on the business's own site, or a marketplace. */
  kind?: "app_store" | "reseller" | "marketplace";
  /**
   * What the person answers with each upload (default both): the store's
   * commission rate, and the date the deposit reached the bank. A reseller
   * whose report has its fees and payouts asks nothing.
   */
  asks?: readonly ("commission" | "depositDate")[];
  /** One sentence shown under the store's name in onboarding. */
  description: string;
  /** Plain steps for downloading one month's reports from the store. */
  howToDownload: string;
  /** File extensions accepted, e.g. [".txt", ".csv"]. */
  fileTypes: readonly string[];
}

/**
 * What the person answers when bringing in one store month, handed to
 * parseFiles in connection.settings alongside the saved settings.
 */
export interface StoreMonthAnswers {
  /** The store's commission rate in basis points (1500 or 3000). */
  commissionBps: number;
  /** The date the month's deposit reached the bank (YYYY-MM-DD). */
  depositOn: string;
}

/** Thrown when the source says the stored authorization no longer works. */
export class NeedsReauthError extends Error {}

/**
 * Thrown by sync() when it fails after the source gave it new credentials
 * (a refreshed token that replaces the old one): the new credentials are
 * still kept, so the next sync can use them.
 */
export class SyncFailedError extends Error {
  constructor(message: string, readonly credentials: unknown, readonly cause?: unknown) {
    super(message);
  }
}

export interface Adapter {
  key: string;
  displayName: string;
  capabilities: readonly Capability[];

  /** Present on sources that are connected (not built in or file uploads). */
  setup?: SourceSetup;
  /** Present on adapters that bring in history from another program's files. */
  history?: HistorySetup;
  /** Present on adapters that read a store's monthly financial reports. */
  storeReports?: StoreReportSetup;
  /** The page under docs/sources/ that explains this source to the people using it, without ".md". */
  docsPage?: string;

  /** Starts authorization and returns what to store on the connection. */
  connect(business: BusinessContext, options?: ConnectOptions): Promise<ConnectResult>;
  /**
   * Completes authorization after the user comes back. Given the callback's
   * query parameters and the pending values connect() returned. Optional.
   */
  finishConnect?(params: Record<string, string>, pending: unknown, business: BusinessContext): Promise<FinishConnectResult>;
  /**
   * For sources with setup.keyFields: checks the keys work (a test call) and
   * returns what to store, as finishConnect does. Throws AdapterInputError
   * with plain words when they don't.
   */
  connectWithKeys?(values: Record<string, string>, business: BusinessContext): Promise<FinishConnectResult>;
  /** Raw events since the cursor, plus the next cursor. Safe to run twice. */
  sync(connection: Connection, cursor: unknown): Promise<SyncResult>;
  /**
   * Verifies the caller. For the manual adapter, returns the entry as raw
   * events; for connected sources, use handleSourceWebhook. Optional.
   */
  handleWebhook?(request: InboundRequest, connection: Connection): Promise<RawEventInput[]>;
  /**
   * Verifies a notification from a connected source (signature, freshness)
   * and says which connection it is about. Throws on a bad signature.
   */
  handleSourceWebhook?(request: InboundRequest): Promise<WebhookResult | null>;
  /** Turns an uploaded export into raw events. Optional. */
  parseFile?(file: UploadedFile, connection: Connection, business: BusinessContext): Promise<RawEventInput[]>;
  /**
   * Turns a set of files that only make sense together (one store month's
   * reports) into raw events. Optional.
   */
  parseFiles?(files: UploadedFile[], connection: Connection, business: BusinessContext): Promise<RawEventInput[]>;
  /** Things in an uploaded file that parseFile leaves out, in plain words (e.g. "Investment accounts aren't brought in"). Optional. */
  fileNotes?(file: UploadedFile): string[];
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
