type Env = Record<string, string | undefined>;
export const DEFAULT_EMAIL_FROM: string;
export function pooledUrl(url: string): string;
export function directUrl(url: string): string;
export function ownerUrl(env?: Env): string | undefined;
export function derivedEnv(env?: Env): Record<string, string>;
export function applyDerivedEnv(env?: Env): void;
