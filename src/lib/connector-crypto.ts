export const BROWSER_KEY_BYTES = 32;
export const CONNECTOR_PURPOSE = "connector-relay";
const CODE_LABEL = "zumzum/connector-code/v1";
const CODE_MODULUS = 1_000_000;

export function connectorStatement(connectorId: string, client: string): Uint8Array {
  return new TextEncoder().encode(`${connectorId.toLowerCase()}\n${client.trim()}`);
}

export async function matchCode(browserKey: Uint8Array): Promise<string> {
  const label = new TextEncoder().encode(CODE_LABEL);
  const input = new Uint8Array(label.byteLength + browserKey.byteLength);
  input.set(label, 0);
  input.set(browserKey, label.byteLength);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", input));
  const value = new DataView(digest.buffer).getUint32(0, false) % CODE_MODULUS;
  const digits = String(value).padStart(6, "0");
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}
