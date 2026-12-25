// Compile-time constants (`import.meta.env.*`, `process.env.NODE_ENV`, user `define`) for a build. Split out of build.ts.
import { collectPlasmoEnvDefines } from "../compat/plasmo";
import type { ResolvedExtkitConfig } from "../types";

/**
 * `envObj` is the plain object behind `import.meta.env`; `envDefine` is the same data as Bun `define`
 * entries, plus Plasmo env values and the user's own `define`.
 */
export function createBuildDefines(
  config: Pick<ResolvedExtkitConfig, "browser" | "manifestVersion" | "rootDir" | "define">,
  buildMode: string,
): { envObj: Record<string, unknown>; envDefine: Record<string, string> } {
  const envObj = {
    BROWSER: config.browser,
    MANIFEST_VERSION: config.manifestVersion,
    MODE: buildMode,
    DEV: buildMode === "development",
    PROD: buildMode === "production",
  };
  const userDefine: Record<string, string> = {};
  for (const [k, v] of Object.entries(config.define ?? {})) {
    userDefine[k] =
      typeof v === "string" &&
      (v === "true" || v === "false" || v === "null" || v.startsWith('"') || v.startsWith("{") || v.startsWith("["))
        ? v
        : JSON.stringify(v);
  }
  const envDefine: Record<string, string> = {
    // The whole object, for `const { BROWSER } = import.meta.env` and `import.meta.env["BROWSER"]`; the dotted names below win where they match.
    "import.meta.env": JSON.stringify(envObj),
    "import.meta.env.BROWSER": JSON.stringify(envObj.BROWSER),
    "import.meta.env.MANIFEST_VERSION": JSON.stringify(envObj.MANIFEST_VERSION),
    "import.meta.env.MODE": JSON.stringify(envObj.MODE),
    "import.meta.env.DEV": JSON.stringify(envObj.DEV),
    "import.meta.env.PROD": JSON.stringify(envObj.PROD),
    "process.env.NODE_ENV": JSON.stringify(buildMode),
    ...collectPlasmoEnvDefines(config.rootDir),
    ...userDefine,
  };
  return { envObj, envDefine };
}
