// What the Puppeteer and Selenium helpers share to start Firefox with an extension: find Firefox, build the project for it, and
// work out what the test needs to open the extension's pages. Runs on Node and on Bun, so it uses no Bun API and imports no build code.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveBrowserBinary } from "../browsers/browser";
import { builtOrBuild } from "./chrome-launch";

export interface FirefoxExtensionSetup {
  rootDir: string;
  /** The Firefox that will be started. */
  binary: string;
  /** The folder that was built and must be installed. */
  outDir: string;
  /** The add-on's own id (`browser_specific_settings.gecko.id`), for example `my-ext@example.com`. */
  geckoId: string;
  /** The id in the add-on's `moz-extension://` address. It is chosen here and told to Firefox, so no page needs it asked for. */
  uuid: string;
  /** Preferences for the Firefox that is started. */
  prefs: Record<string, string | number | boolean>;
  /** Environment for the Firefox that is started: system access, so a test can open the add-on's own pages, and headless. */
  env: Record<string, string>;
}

/**
 * Finds Firefox, builds the project for it and prepares what the test tool needs: the add-on's id, the id to use in its
 * addresses, the preferences that make the address predictable and switch off the optional-permission question, and the
 * environment that lets a test open `moz-extension://` pages.
 */
export async function prepareFirefoxExtension(
  options: { rootDir?: string | undefined; binary?: string | undefined; headless?: boolean | undefined; outDir?: string | undefined; extkitCommand: string[] },
): Promise<FirefoxExtensionSetup> {
  const rootDir = options.rootDir ?? process.env.EXTKIT_ROOT_DIR ?? process.cwd();
  const resolved = resolveBrowserBinary("firefox", { flag: options.binary, rootDir });
  if (!resolved) {
    throw new Error(`No Firefox was found. Install it, or pass { binary } or set EXTKIT_GECKO_BINARY.`);
  }
  const outDir = await builtOrBuild("firefox", rootDir, options.extkitCommand, options.outDir);
  const manifest = JSON.parse(await readFile(join(outDir, "manifest.json"), "utf8")) as {
    browser_specific_settings?: { gecko?: { id?: string } };
    applications?: { gecko?: { id?: string } };
  };
  const geckoId = manifest.browser_specific_settings?.gecko?.id ?? manifest.applications?.gecko?.id;
  if (!geckoId) {
    throw new Error(`The Firefox build has no browser_specific_settings.gecko.id in ${join(outDir, "manifest.json")}, so its pages cannot be opened. Set \`manifest.browser_specific_settings.gecko.id\` in extkit.config.`);
  }
  const uuid = randomUUID();
  return {
    rootDir,
    binary: resolved.path,
    outDir,
    geckoId,
    uuid,
    prefs: {
      "extensions.webextensions.uuids": JSON.stringify({ [geckoId]: uuid }),
      // Firefox asks the user before it grants an optional permission; a test cannot answer.
      "extensions.webextOptionalPermissionPrompts": false,
    },
    env: { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1", ...(options.headless === false ? {} : { MOZ_HEADLESS: "1" }) },
  };
}
