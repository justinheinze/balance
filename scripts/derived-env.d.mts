type Env = Record<string, string | undefined>;
export function pooledUrl(url: string): string;
export function directUrl(url: string): string;
export function derivedEnv(env?: Env): Record<string, string>;
export function applyDerivedEnv(env?: Env): void;
