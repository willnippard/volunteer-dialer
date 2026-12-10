import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTypeScript,
  {
    files: ["src/lib/**", "src/components/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/phonebank/*", "@/app/*"],
              message: "Shared code can't depend on one app. Move what you need into src/lib.",
            },
          ],
        },
      ],
    },
  },
  globalIgnores([".next/**", "coverage/**", "next-env.d.ts"]),
]);
