import awsSslProfiles from "aws-ssl-profiles";

const DEFAULT_PORT = 5432;
const signers = new Map();

export async function rdsIamToken({ host, port, user, region }) {
  const key = `${host}:${port}:${user}:${region}`;
  let signer = signers.get(key);
  if (!signer) {
    const { Signer } = await import("@aws-sdk/rds-signer");
    signer = new Signer({ hostname: host, port, username: user, region });
    signers.set(key, signer);
  }
  return signer.getAuthToken();
}

export function usesIamAuth(env = process.env) {
  return env.DATABASE_IAM_AUTH?.trim() === "true";
}

function iamRegion(env) {
  const region = env.DATABASE_IAM_REGION?.trim() || env.AWS_REGION?.trim() || env.AWS_DEFAULT_REGION?.trim();
  if (!region) {
    throw new Error("DATABASE_IAM_AUTH needs DATABASE_IAM_REGION or AWS_REGION to sign the token");
  }
  return region;
}

export function databaseConfig(url, env = process.env, tokenSource = rdsIamToken) {
  if (!usesIamAuth(env)) return { connectionString: url };
  const parsed = new URL(url);
  if (parsed.password) {
    throw new Error("DATABASE_IAM_AUTH expects a database URL without a password");
  }
  const target = {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : DEFAULT_PORT,
    user: decodeURIComponent(parsed.username),
  };
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!target.host || !target.user || !database) {
    throw new Error("DATABASE_IAM_AUTH needs host, user and database in the database URL");
  }
  const region = iamRegion(env);
  return {
    ...target,
    database,
    password: () => tokenSource({ ...target, region }),
    ssl: { ca: awsSslProfiles.ca, rejectUnauthorized: true },
  };
}
