// Says which runtime started the launcher when it is not Node or Bun. Plain ESM with no imports, so it loads anywhere.

/**
 * A warning for runtimes that can start the launcher but are not supported, or undefined. Deno runs the launcher through its Node compatibility
 * layer; the build itself always runs on Bun. `EXTKIT_NO_RUNTIME_WARNING=1` silences it.
 */
export function runtimeWarning({ globals = globalThis, env = process.env } = {}) {
  if (env.EXTKIT_NO_RUNTIME_WARNING === "1") return undefined;
  if (typeof globals.Bun !== "undefined") return undefined;
  if (typeof globals.Deno === "undefined") return undefined;
  return (
    "extkit: running from Deno is not officially supported. This launcher only finds Bun and hands the work to it, so the build is a Bun build.\n" +
    "  Deno's own bundler and permissions model are not used, and nothing here is tested on Deno releases. Install Bun (https://bun.sh) for the supported setup.\n" +
    "  Silence this with EXTKIT_NO_RUNTIME_WARNING=1.\n"
  );
}
