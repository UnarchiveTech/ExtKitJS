// The GitHub Actions workflow `extkit publish --init-ci --target safari` writes: archive the Safari app on a macOS
// runner and upload it to App Store Connect when a version tag is pushed.
import { ACTION_PINS, GENERATED_WORKFLOW_BUN_VERSION } from "./index";

export interface SafariWorkflowOptions {
  rootDir?: string;
  write?: boolean;
  /** Bun version the workflow installs. Defaults to {@link GENERATED_WORKFLOW_BUN_VERSION}. */
  bunVersion?: string;
}

export const SAFARI_WORKFLOW_SECRETS = ["APPLE_TEAM_ID", "APPSTORE_API_KEY_ID", "APPSTORE_API_ISSUER_ID", "APPSTORE_API_KEY_P8"] as const;

/**
 * - A pull request runs `--dry-run` with placeholder values, so a broken Xcode project shows up before a release and no
 *   secret is exposed to code from a fork.
 * - A `v*` tag (or a manual run) uploads. Secrets are mapped only on the steps that need them: not on `bun install`,
 *   not on the build.
 * - The API key is written to a file in the runner's temp directory for the one step and deleted afterwards.
 * - The build number is the default (UTC time), which rises on every run; `github.run_number` would not, if an earlier
 *   upload used a larger number.
 */
export async function generateSafariPublishWorkflow(
  options: SafariWorkflowOptions = {},
): Promise<{ path: string; yaml: string; written: boolean }> {
  const rootDir = options.rootDir ?? process.cwd();
  const outPath = `${rootDir.replaceAll("\\", "/")}/.github/workflows/safari-publish.yml`;
  const bunVersion = options.bunVersion ?? GENERATED_WORKFLOW_BUN_VERSION;

  const yaml = `name: Safari Publish

on:
  push:
    tags:
      - "v*"
  pull_request:
    branches:
      - main
  workflow_dispatch:

permissions:
  contents: read

jobs:
  safari:
    # macOS runners cost about ten times a Linux runner's minutes; this job is the only one that needs one.
    runs-on: macos-latest
    timeout-minutes: 45
    steps:
      - uses: actions/checkout@${ACTION_PINS.checkout}
        with:
          persist-credentials: false

      - uses: oven-sh/setup-bun@${ACTION_PINS.setupBun}
        with:
          bun-version: "${bunVersion}"

      - name: Install dependencies
        run: bun install --frozen-lockfile

      - name: Dry run (build, convert, print the Xcode commands)
        if: github.event_name == 'pull_request'
        env:
          APPSTORE_API_KEY_ID: dry-run
          APPSTORE_API_ISSUER_ID: dry-run
          APPSTORE_API_KEY_PATH: dry-run.p8
        run: bunx extkit publish --target safari --dry-run --team "DRYRUN0000"

      - name: Write the App Store Connect key
        if: github.event_name != 'pull_request'
        env:
          APPSTORE_API_KEY_P8: \${{ secrets.APPSTORE_API_KEY_P8 }}
        run: |
          printf '%s' "$APPSTORE_API_KEY_P8" > "$RUNNER_TEMP/AuthKey.p8"
          chmod 600 "$RUNNER_TEMP/AuthKey.p8"
          echo "APPSTORE_API_KEY_PATH=$RUNNER_TEMP/AuthKey.p8" >> "$GITHUB_ENV"

      - name: Archive and upload to App Store Connect
        if: github.event_name != 'pull_request'
        env:
          APPSTORE_API_KEY_ID: \${{ secrets.APPSTORE_API_KEY_ID }}
          APPSTORE_API_ISSUER_ID: \${{ secrets.APPSTORE_API_ISSUER_ID }}
        run: bunx extkit publish --target safari --team "\${{ secrets.APPLE_TEAM_ID }}"

      - name: Remove the App Store Connect key
        if: always() && github.event_name != 'pull_request'
        run: rm -f "$RUNNER_TEMP/AuthKey.p8"
`;

  if (options.write) {
    const { mkdir } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    await mkdir(dirname(outPath), { recursive: true });
    await Bun.write(outPath, yaml);
  }
  return { path: outPath, yaml, written: Boolean(options.write) };
}
