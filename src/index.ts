export { defineConfig, defineBunextModule, loadConfig, saveProjectDefaults } from "./config";
export { buildExtension, deduplicateSharedCssChunks, findCaseMismatchImports, findAffectedExtensions } from "./build";
export { startDevServer, classifyDevChange } from "./dev";
export { auditExtension, generateReviewerNotes } from "./audit";
export { checkWxtProject } from "./check";
export {
  compareBuildOutputs,
  inspectEntrypoint,
  verifyDeterministicBuild,
  type DeterministicBuildReport,
  type BuildParityReport,
  type EntrypointInspectResult,
} from "./parity";
export { findBrowserExecutable, launchExtensionBrowser, runExtension } from "./browser";
export { ContentSecurityPolicy, explainManifestPermissions, resolveVendorManifestKeys } from "./manifest";
export { discoverEntrypoints } from "./entrypoints";
export {
  zipDirectory,
  readZipEntry,
  createSubmissionBundle,
  generateUpdateManifest,
  getPackFileExtension,
  formatPackFilename,
  type UpdateManifestOptions,
  type SubmissionBundleOptions,
  type SubmissionBundleResult,
} from "./pack";
export {
  rehearseMigration,
  rehearseUpgrade,
  runBrowserFixture,
  createFailureReport,
  verifyMigration,
  runSmokeCheck,
  type MigrationRehearsalResult,
  type UpgradeRehearsalResult,
  type BrowserFixtureSpec,
  type BrowserFixtureResult,
  type FailureReportInput,
  type RedactedFailureReport,
  type VerifyMigrationResult,
  type SmokeCheckResult,
} from "./rehearsal";
export { initProject } from "./init";
export { inspectAgentTools } from "./webmcp";
export { handleMcpRequest, startMcpServer } from "./mcp-server";
export {
  prepareProject,
  createAutoImportsPlugin,
  createJsoncPlugin,
  createQueryImportsPlugin,
} from "./prepare";
export { storage } from "./storage";
export { collectUsedI18nKeys, pruneUnusedLocaleKeys } from "./assets";
export {
  browser,
  type BrowserApi,
  type BrowserApiAugmentation,
} from "./browser-api";
export { i18n } from "./i18n";
export { vuePlugin, sveltePlugin, tailwindPlugin, solidPlugin, unocssPlugin, packedLocalesPlugin } from "./frameworks";
export {
  fromVitePlugin,
  fromRollupPlugin,
  fromRolldownPlugin,
  fromEsbuildPlugin,
  fromUnplugin,
} from "./vite-compat";
export { publishExtension } from "./publish";
export {
  registerRpcService,
  createRpcClient,
  createRpcPlugin,
  registerMainWorldRpcRelay,
  createMainWorldRpcClient,
  registerRpcPort,
  createRpcPortClient,
} from "./rpc";
export type { RpcPortChannel } from "./rpc";
export { WebDriverBiDiClient } from "./bidi";
export {
  createExtensionTestContext,
  createFakeStorage,
  createFakeBrowserApi,
  simulateServiceWorkerRestart,
} from "./testing";
export { splitShadowRootCss } from "./css";
export {
  convertSafariExtension,
  type SafariConvertOptions,
  type SafariConvertResult,
  type SafariConvertStage,
} from "./safari";
export { isPlasmoProject, discoverPlasmoEntrypoints, migratePlasmoProject } from "./plasmo";
export {
  detectSourceFramework,
  resolveExtensionPackageRoot,
  isExtensionJsProject,
  migrateExtensionJsProject,
  isCrxjsProject,
  migrateCrxjsProject,
  upgradeManifestMv2ToMv3,
} from "./extensionjs-migrate";
export { migrateWxtProject } from "./wxt-migrate";
export {
  defineBackground,
  defineContentScript,
  defineUnlistedScript,
  injectScript,
  createContentScriptContext,
  createShadowRootUi,
  registerRuntimeContentScript,
  defineNetRules,
  defineAppConfig,
  useAppConfig,
  ensureOffscreenDocument,
  registerUserScript,
  executeUserScript,
  openSidePanel,
  keepAlive,
} from "./runtime";
export {
  defineAgentTool,
  getAgentTools,
  executeAgentTool,
  unregisterAgentTool,
  provideAgentContext,
  clearAgentContext,
} from "./webmcp";
export { runDoctor, type DoctorCheck, type DoctorReport } from "./doctor";
export {
  generateStoreListing,
  type LocalizedStoreListing,
  type StoreListingOptions,
  type StoreListingResult,
} from "./listing";
export {
  launchTestExtension,
  type LaunchTestExtensionOptions,
  type TestExtensionHandle,
  type TestExtensionPage,
} from "./test-runner";
export type * from "./types";
