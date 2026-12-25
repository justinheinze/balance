import { describe, expect, it } from "vitest";
import { setVapidDetails } from "web-push";
import { applyDerivedEnv, derivedEnv, directUrl, ownerUrl, pooledUrl } from "../scripts/derived-env.mjs";

const owner = "postgresql://neondb_owner:npg_FakePassw0rd@ep-cool-name-a1b2c3d4.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";

describe("settings derived from the owner connection", () => {
  it("are the same every time and differ from each other", () => {
    const a = derivedEnv({ DATABASE_URL_OWNER: owner });
    const b = derivedEnv({ DATABASE_URL_OWNER: owner });
    expect(a).toEqual(b);
    expect(Object.keys(a).sort()).toEqual(["AUTH_SECRET", "CONNECTION_SECRETS_KEY", "DATABASE_URL", "VAPID_PRIVATE_KEY", "VAPID_PUBLIC_KEY"]);
    expect(Buffer.from(a.AUTH_SECRET!, "base64")).toHaveLength(32);
    expect(Buffer.from(a.CONNECTION_SECRETS_KEY!, "base64")).toHaveLength(32);
    expect(a.AUTH_SECRET).not.toBe(a.CONNECTION_SECRETS_KEY);
    expect(derivedEnv({ DATABASE_URL_OWNER: owner.replace("npg_FakePassw0rd", "npg_Other") }).AUTH_SECRET).not.toBe(a.AUTH_SECRET);
  });

  it("make the app's own login on Neon's pooled address, never the owner", () => {
    const u = new URL(derivedEnv({ DATABASE_URL_OWNER: owner }).DATABASE_URL!);
    expect(u.username).toBe("ledger_app_login");
    expect(u.password).toMatch(/^[0-9a-f]{36}$/);
    expect(u.hostname).toBe("ep-cool-name-a1b2c3d4-pooler.us-east-1.aws.neon.tech");
    expect(u.searchParams.get("sslmode")).toBe("require");
    expect(u.toString()).not.toContain("npg_FakePassw0rd");
  });

  it("make a VAPID pair Web Push accepts", () => {
    const d = derivedEnv({ DATABASE_URL_OWNER: owner });
    expect(() => setVapidDetails("mailto:test@example.com", d.VAPID_PUBLIC_KEY!, d.VAPID_PRIVATE_KEY!)).not.toThrow();
  });

  it("never replace a value that is already set, and need the owner connection", () => {
    expect(derivedEnv({})).toEqual({});
    const d = derivedEnv({ DATABASE_URL_OWNER: owner, AUTH_SECRET: "mine", DATABASE_URL: "postgres://x:y@h/db", VAPID_PUBLIC_KEY: "p" });
    expect(Object.keys(d)).toEqual(["CONNECTION_SECRETS_KEY"]);
  });

  it("drop the owner connection from the running app's environment", () => {
    const env: Record<string, string | undefined> = { DATABASE_URL_OWNER: owner };
    applyDerivedEnv(env);
    expect(env.DATABASE_URL_OWNER).toBeUndefined();
    expect(env.DATABASE_URL).toContain("ledger_app_login");
  });

  it("switch between Neon's direct and pooled addresses, leaving others alone", () => {
    const pooled = pooledUrl(owner);
    expect(pooled).toContain("-pooler.");
    expect(pooledUrl(pooled)).toBe(pooled);
    expect(directUrl(pooled)).toBe(new URL(owner).toString());
    expect(pooledUrl("postgres://a:b@localhost:5432/balance")).toBe("postgres://a:b@localhost:5432/balance");
  });

  it("use Neon and Resend added through Vercel, never running as the owner", () => {
    const pooledOwner = pooledUrl(owner);
    const env: Record<string, string | undefined> = {
      DATABASE_URL: pooledOwner,
      DATABASE_URL_UNPOOLED: owner,
      PGPASSWORD: "npg_FakePassw0rd",
      POSTGRES_URL: pooledOwner,
      PGHOST: "ep-cool-name-a1b2c3d4-pooler.us-east-1.aws.neon.tech",
      RESEND_API_KEY: "re_fake_key",
    };
    expect(ownerUrl(env)).toBe(new URL(owner).toString());
    applyDerivedEnv(env);
    expect(new URL(env.DATABASE_URL!).username).toBe("ledger_app_login");
    expect(env.AUTH_RESEND_KEY).toBe("re_fake_key");
    expect(env.AUTH_EMAIL_FROM).toBe("two pans <onboarding@resend.dev>");
    expect(env.AUTH_SECRET).toBeTruthy();
    // Everything carrying the owner password is gone; harmless ones stay.
    expect(env.DATABASE_URL_UNPOOLED).toBeUndefined();
    expect(env.PGPASSWORD).toBeUndefined();
    expect(env.POSTGRES_URL).toBeUndefined();
    expect(env.PGHOST).toBeDefined();
    expect(Object.values(env).some((v) => v?.includes("npg_FakePassw0rd"))).toBe(false);
  });

  it("leave a hand-set app login alone, whatever its name", () => {
    const d = derivedEnv({ DATABASE_URL: "postgres://twopans_app:pw@ep-x-pooler.us-east-1.aws.neon.tech/neondb" });
    expect(d).toEqual({});
  });
});
