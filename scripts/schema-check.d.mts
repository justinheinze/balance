export function expectedSchemaVersion(journalPath?: string): number;
export function databaseSchemaVersion(connectionString: string): Promise<number>;
export function waitForSchema(opts: {
  url: string;
  expected?: number;
  waitSeconds?: number;
  everySeconds?: number;
  log?: (line: string) => void;
  read?: (url: string) => Promise<number>;
  sleep?: (ms: number) => Promise<void>;
}): Promise<"ready" | "behind" | "unknown">;
