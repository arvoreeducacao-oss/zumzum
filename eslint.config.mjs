import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const config = [
  { ignores: [".next/**", "node_modules/**", "data/**", "next-env.d.ts", "desktop/**"] },
  ...nextVitals,
  ...nextTypescript,
  {
    files: ["extension/**/*.js", "extension/**/*.mjs"],
    rules: { "@typescript-eslint/no-require-imports": "off", "@typescript-eslint/no-this-alias": "off" },
  },
];

export default config;
