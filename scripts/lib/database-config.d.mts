import type { ConnectionOptions } from "node:tls";

export type DatabaseEnv = Record<string, string | undefined>;

export type IamTarget = { host: string; port: number; user: string; region: string };

export type IamTokenSource = (target: IamTarget) => Promise<string>;

export type IamDatabaseConfig = {
  host: string;
  port: number;
  user: string;
  database: string;
  password: () => Promise<string>;
  ssl: ConnectionOptions;
};

export type DatabaseConfig = { connectionString: string } | IamDatabaseConfig;

export function rdsIamToken(target: IamTarget): Promise<string>;

export function usesIamAuth(env?: DatabaseEnv): boolean;

export function databaseConfig(url: string, env?: DatabaseEnv, tokenSource?: IamTokenSource): DatabaseConfig;
