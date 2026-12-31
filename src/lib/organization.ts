import { allowedDomains } from "./config";

export type Organization = { name: string; emailExample: string; phoneApp: string };

type Env = Record<string, string | undefined>;

const NAME_CHARS = 60;

export const DEFAULT_ORGANIZATION: Organization = { name: "empresa", emailExample: "nome@exemplo.com", phoneApp: "app" };

export function organization(env: Env = process.env): Organization {
  const name = env.AVEIA_ORG_NAME?.trim().slice(0, NAME_CHARS);
  const phoneApp = env.AVEIA_PHONE_APP_NAME?.trim().slice(0, NAME_CHARS);
  const domain = allowedDomains(env)[0];
  return {
    name: name || DEFAULT_ORGANIZATION.name,
    emailExample: domain ? `nome@${domain}` : DEFAULT_ORGANIZATION.emailExample,
    phoneApp: phoneApp || DEFAULT_ORGANIZATION.phoneApp,
  };
}
