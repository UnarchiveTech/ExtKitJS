export interface SafariConvertOptions {
  outDir: string;
  appName: string;
  bundleIdentifier?: string;
  projectLocation?: string;
}

/**
 * Wraps a built Safari WebExtension bundle into an Xcode project on macOS.
 */
export async function convertSafariExtension(
  options: SafariConvertOptions,
): Promise<{ ok: boolean; message: string }> {
  if (process.platform !== "darwin") {
    return {
      ok: false,
      message:
        "Safari Xcode wrapper requires macOS with Xcode (`xcrun safari-web-extension-converter`). WebExtension assets were still built to outDir.",
    };
  }

  const args = [
    "safari-web-extension-converter",
    options.outDir,
    "--app-name",
    options.appName,
    "--no-open",
    "--no-prompt",
    ...(options.bundleIdentifier ? ["--bundle-identifier", options.bundleIdentifier] : []),
    ...(options.projectLocation ? ["--project-location", options.projectLocation] : []),
  ];

  const proc = Bun.spawn(["xcrun", ...args], { stdout: "pipe", stderr: "pipe" });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const err = await new Response(proc.stderr).text();
    return { ok: false, message: err || `xcrun exited with code ${exitCode}` };
  }

  return { ok: true, message: "Safari Xcode project generated successfully." };
}
