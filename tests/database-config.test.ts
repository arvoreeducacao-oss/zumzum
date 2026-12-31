import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { databaseConfig, rdsIamToken, usesIamAuth, type IamDatabaseConfig } from "../scripts/lib/database-config.mjs";
import { hasTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

const IAM_ENV = { DATABASE_IAM_AUTH: "true", DATABASE_IAM_REGION: "us-east-1" };
const IAM_URL = "postgres://aveia_app@tools.cluster.example.us-east-1.rds.amazonaws.com:5432/aveia";

function iamConfig(url: string, env: Record<string, string>, tokenSource = vi.fn(async () => "token")): IamDatabaseConfig {
  return databaseConfig(url, env, tokenSource) as IamDatabaseConfig;
}

describe("database config without IAM auth", () => {
  it("keeps the connection string as it is", () => {
    const url = "postgres://aveia:secret@localhost:5544/aveia?sslmode=disable";
    expect(databaseConfig(url, {})).toEqual({ connectionString: url });
    expect(databaseConfig(url, { DATABASE_IAM_AUTH: "false" })).toEqual({ connectionString: url });
  });

  it("turns IAM auth on only with the exact value true", () => {
    expect(usesIamAuth({})).toBe(false);
    expect(usesIamAuth({ DATABASE_IAM_AUTH: "1" })).toBe(false);
    expect(usesIamAuth({ DATABASE_IAM_AUTH: " true " })).toBe(true);
  });
});

describe("database config with IAM auth", () => {
  it("splits the URL and verifies the RDS certificate", () => {
    const config = iamConfig(IAM_URL, IAM_ENV);
    expect(config).not.toHaveProperty("connectionString");
    expect(config.host).toBe("tools.cluster.example.us-east-1.rds.amazonaws.com");
    expect(config.port).toBe(5432);
    expect(config.user).toBe("aveia_app");
    expect(config.database).toBe("aveia");
    expect(config.ssl.rejectUnauthorized).toBe(true);
    expect(Array.isArray(config.ssl.ca) && config.ssl.ca.length).toBeGreaterThan(0);
  });

  it("asks the token source for a new token on every call", async () => {
    let issued = 0;
    const tokenSource = vi.fn(async () => `token-${++issued}`);
    const config = iamConfig("postgres://aveia_app@db.internal/aveia", { DATABASE_IAM_AUTH: "true", AWS_REGION: "sa-east-1" }, tokenSource);
    expect(await config.password()).toBe("token-1");
    expect(await config.password()).toBe("token-2");
    expect(tokenSource).toHaveBeenCalledTimes(2);
    expect(tokenSource).toHaveBeenLastCalledWith({ host: "db.internal", port: 5432, user: "aveia_app", region: "sa-east-1" });
  });

  it("prefers DATABASE_IAM_REGION over AWS_REGION", async () => {
    const tokenSource = vi.fn(async () => "token");
    const config = iamConfig(IAM_URL, { ...IAM_ENV, AWS_REGION: "sa-east-1" }, tokenSource);
    await config.password();
    expect(tokenSource).toHaveBeenCalledWith(expect.objectContaining({ region: "us-east-1" }));
  });

  it("refuses a URL that still carries a password", () => {
    expect(() => databaseConfig("postgres://aveia:secret@db.internal/aveia", IAM_ENV)).toThrow("without a password");
  });

  it("refuses a URL without user or database", () => {
    expect(() => databaseConfig("postgres://db.internal/aveia", IAM_ENV)).toThrow("host, user and database");
    expect(() => databaseConfig("postgres://aveia_app@db.internal", IAM_ENV)).toThrow("host, user and database");
  });

  it("refuses to start without a region to sign the token", () => {
    expect(() => databaseConfig(IAM_URL, { DATABASE_IAM_AUTH: "true" })).toThrow("DATABASE_IAM_REGION or AWS_REGION");
  });
});

describe("RDS IAM token", () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  it("signs a connect token for the target user without calling the network", async () => {
    process.env.AWS_ACCESS_KEY_ID = "test-access-key-id";
    process.env.AWS_SECRET_ACCESS_KEY = "test-secret-access-key";
    delete process.env.AWS_SESSION_TOKEN;
    delete process.env.AWS_PROFILE;
    const token = await rdsIamToken({ host: "db.internal", port: 5432, user: "aveia_app", region: "us-east-1" });
    expect(token.startsWith("db.internal:5432/?")).toBe(true);
    expect(token).toContain("Action=connect");
    expect(token).toContain("DBUser=aveia_app");
    expect(token).toContain("X-Amz-Expires=900");
  });
});

describe.skipIf(!hasTestDatabase)("IAM auth against a real Postgres", () => {
  it("asks for a new token for every new pool connection", async () => {
    const url = new URL(TEST_DATABASE_URL);
    const secret = decodeURIComponent(url.password);
    url.password = "";
    const tokenSource = vi.fn(async () => secret);
    const pool = new pg.Pool({ ...iamConfig(url.toString(), IAM_ENV, tokenSource), ssl: false, max: 2 });
    try {
      const first = await pool.connect();
      const second = await pool.connect();
      const result = await first.query<{ ok: number }>("SELECT 1 AS ok");
      first.release();
      second.release();
      expect(result.rows[0]?.ok).toBe(1);
      expect(tokenSource).toHaveBeenCalledTimes(2);
    } finally {
      await pool.end();
    }
  });
});
