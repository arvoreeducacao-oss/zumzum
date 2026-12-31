import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { LIMITS } from "./src/lib/config";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: projectRoot,
  turbopack: { root: projectRoot },
  poweredByHeader: false,
  agentRules: false,
  serverExternalPackages: ["pg", "@aws-sdk/client-kms", "@aws-sdk/rds-signer", "aws-ssl-profiles"],
  experimental: { proxyClientMaxBodySize: LIMITS.callAudioBytes + 4 * 1024 * 1024 },
  async redirects() {
    return [{ source: "/atalho/mandar-pro-aveia.shortcut", destination: "/atalho/Mandar%20pro%20Aveia.shortcut", permanent: false }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
