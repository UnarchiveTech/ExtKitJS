import { existsSync } from "node:fs";
import { join } from "node:path";
import { auditExtension } from "./audit";
import { buildExtension } from "./build";
import { loadConfig, type LoadConfigOverrides } from "./config";

const PERMISSION_DESCRIPTIONS: Record<string, string> = {
  storage: "Persist user preferences and extension state locally or across synced browser profiles.",
  tabs: "Inspect or navigate open browser tabs required by user-initiated extension actions.",
  activeTab: "Access the currently active tab only when the user explicitly invokes the extension.",
  scripting: "Inject scripts or styles into matching pages on demand.",
  sidePanel: "Display the extension UI inside the browser side panel.",
  offscreen: "Run DOM/audio/clipboard work in a hidden offscreen document for MV3 compliance.",
  declarativeNetRequest: "Apply declarative network request rules without intercepting page traffic in JS.",
  declarativeNetRequestWithHostAccess: "Apply declarative network rules scoped to granted host origins.",
  userScripts: "Register and execute user-provided scripts safely in isolated user-script worlds.",
  cookies: "Read or update cookies for authenticated user workflows on permitted domains.",
  alarms: "Schedule periodic background tasks in MV3 service workers.",
  notifications: "Show desktop notifications for background events requested by the user.",
  contextMenus: "Add right-click context menu actions.",
  nativeMessaging: "Communicate with a companion local native messaging host application.",
};

export interface StoreListingOptions extends LoadConfigOverrides {
  write?: boolean;
  outFile?: string;
}

export interface StoreListingResult {
  name: string;
  version: string;
  description: string;
  browser: string;
  manifestVersion: 2 | 3;
  permissions: Array<{ permission: string; justification: string }>;
  hostPermissions: string[];
  icons: Record<string, string>;
  auditOk: boolean;
  markdown: string;
  outPath?: string;
}

/**
 * Generates a Chrome Web Store / Firefox AMO submission summary and permission-justification
 * table from the built `manifest.json` and `auditExtension()` report.
 */
export async function generateStoreListing(
  rootDir = process.cwd(),
  options: StoreListingOptions = {},
): Promise<StoreListingResult> {
  const cfg = await loadConfig(rootDir, options);
  const manifestPath = join(cfg.outDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    await buildExtension(rootDir, options);
  }

  const manifest = (await Bun.file(manifestPath).json()) as {
    name?: string;
    version?: string;
    description?: string;
    manifest_version?: 2 | 3;
    permissions?: string[];
    host_permissions?: string[];
    icons?: Record<string, string>;
  };
  const audit = await auditExtension(rootDir, options);

  const name = manifest.name ?? "Extension";
  const version = manifest.version ?? "0.1.0";
  const description = manifest.description ?? "";
  const mv = (manifest.manifest_version ?? cfg.manifestVersion) as 2 | 3;
  const perms = (manifest.permissions ?? []).map((permission) => ({
    permission,
    justification:
      PERMISSION_DESCRIPTIONS[permission] ??
      `Required for ${permission} extension functionality.`,
  }));
  const hostPermissions = manifest.host_permissions ?? [];
  const icons = manifest.icons ?? {};

  const permRows =
    perms.length > 0
      ? perms.map((p) => `| \`${p.permission}\` | ${p.justification} |`).join("\n")
      : "| *(none)* | No API permissions requested. |";

  const hostRows =
    hostPermissions.length > 0
      ? hostPermissions.map((h) => `- \`${h}\``).join("\n")
      : "- *(none)*";

  const iconList =
    Object.keys(icons).length > 0
      ? Object.entries(icons)
          .map(([size, path]) => `- ${size}×${size}: \`${path}\``)
          .join("\n")
      : "- *(none declared)*";

  const markdown = `# ${name} (v${version}) — Store Submission Summary

- **Target:** ${cfg.browser} (MV${mv})
- **Audit status:** ${audit.ok ? "PASS" : `FAIL (${audit.findings.filter((f) => f.level === "error").length} errors)`}
${description ? `- **Short description:** ${description}\n` : ""}
## Permission Justifications

| Permission | Reviewer Justification |
| :--- | :--- |
${permRows}

## Host Permissions

${hostRows}

## Icons

${iconList}
`;

  let outPath: string | undefined;
  if (options.write) {
    outPath = options.outFile ?? join(cfg.rootDir, "STORE_LISTING.md");
    await Bun.write(outPath, markdown);
  }

  return {
    name,
    version,
    description,
    browser: cfg.browser,
    manifestVersion: mv,
    permissions: perms,
    hostPermissions,
    icons,
    auditOk: audit.ok,
    markdown,
    outPath,
  };
}
