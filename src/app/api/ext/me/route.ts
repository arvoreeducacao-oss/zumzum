import { extensionPreflight, extRoute, json } from "@/lib/http";

export const dynamic = "force-dynamic";

export const OPTIONS = extensionPreflight;

export const GET = extRoute(async ({ user }) => json({ email: user.email, name: user.name }));
