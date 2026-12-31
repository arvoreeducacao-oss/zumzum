const POCKET_IPHONE = /\b(?:iPhone|iPod)\b/;
const POCKET_ANDROID = /\bAndroid\b[^)]*\).*\bMobile\b/;

export function isPhoneUserAgent(userAgent: string | null): boolean {
  if (!userAgent) return false;
  return POCKET_IPHONE.test(userAgent) || POCKET_ANDROID.test(userAgent);
}
