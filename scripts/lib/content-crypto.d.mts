export type ContentEnv = Record<string, string | undefined>;

export type ContentKeyContext = Record<string, string>;

export type ContentCipher = {
  readonly sealed: boolean;
  seal(text: string): string;
  label(text: string): string;
  open(value: string): string;
  tryOpen(value: string): string | null;
  sealBytes(bytes: Uint8Array): Uint8Array;
  openBytes(bytes: Uint8Array): Uint8Array;
  sealJson<Value>(value: Value | null | undefined, visible?: Record<string, unknown>): Value | Record<string, unknown> | null;
  openJson<Value>(value: unknown): Value | null;
};

export const SEALED_PREFIX: string;
export const SEALED_JSON_FIELD: string;
export const PLAIN_CONTENT: ContentCipher;

export function notesVisibleFields(generated: unknown): { templateName: string | null; taskCount: number };
export function contentEncryptionOn(env?: ContentEnv): boolean;
export function isSealedText(value: unknown): boolean;
export function isSealedBytes(value: Uint8Array | null | undefined): boolean;
export function isSealedJson(value: unknown): boolean;
export function contentCipher(dataKey: Uint8Array): ContentCipher;
export function contentKeyProviderName(env?: ContentEnv): "kms" | "local";
export function generateContentKey(context: ContentKeyContext, env?: ContentEnv): Promise<{ plain: Buffer; wrapped: string }>;
export function unwrapContentKey(wrapped: string, context: ContentKeyContext, env?: ContentEnv): Promise<Buffer>;
export function cipherForWrappedKey(wrapped: string, context: ContentKeyContext, env?: ContentEnv): Promise<ContentCipher>;
export function createContentKey(context: ContentKeyContext, env?: ContentEnv): Promise<{ wrapped: string; cipher: ContentCipher }>;
export function forgetContentKeys(): void;
