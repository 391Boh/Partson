import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      "react-hooks/set-state-in-effect": "off",
    },
  },
  globalIgnores([
    ".cache/**",
    ".next/**",
    ".next-dev/**",
    ".next-*/**",
    ".agents/skills/**",
    ".claude/skills/**",
    ".next-home-perf/**",
    ".dev-archive/**",
    ".scratch/**",
    ".scratch2/**",
    "out/**",
    // Generated audit captures and downloaded inspection fixtures are not
    // application sources; /output is also excluded from version control.
    "output/**",
    "build/**",
    "dist/**",
    "next-env.d.ts",
  ]),
]);
