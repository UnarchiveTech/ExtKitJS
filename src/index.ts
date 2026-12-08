export { defineConfig, defineExtkitModule, loadConfig, saveProjectDefaults, createExtkitLogger } from "./config";
export { buildExtension, buildTargets, deduplicateSharedCssChunks, findCaseMismatchImports, findAffectedExtensions, scopePluginToPasses } from "./build";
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
export { analytics, createAnalytics, type AnalyticsConfig, type AnalyticsProviderConfig, type AnalyticsClient } from "./analytics";
export { generateStorePublishWorkflow, type StorePublishWorkflowOptions } from "./publish";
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
  registerMainWorldRpcRelay,
  createMainWorldRpcClient,
  registerRpcPort,
  createRpcPortClient,
} from "./rpc";
export { createRpcPlugin } from "./rpc-plugin";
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
export {
  isPlasmoProject,
  discoverPlasmoEntrypoints,
  migratePlasmoProject,
  parsePlasmoTargetSpec,
  readPlasmoTargets,
  detectPlasmoParcelrcWarning,
  detectPlasmoFeatureWarnings,
} from "./plasmo";
export {
  detectSourceFramework,
  resolveExtensionPackageRoot,
  isExtensionJsProject,
  migrateExtensionJsProject,
  isCrxjsProject,
  migrateCrxjsProject,
  isViteWebExtProject,
  migrateViteWebExtProject,
  isBedframeProject,
  migrateBedframeProject,
  upgradeManifestMv2ToMv3,
  detectExtensionJsRspackWarning,
} from "./extensionjs-migrate";
export {
  startControlBridge,
  readControlSession,
  sendControlCommand,
  getControlSessionPath,
  LogRingBuffer,
  type ControlAction,
  type ControlBridgeHandle,
  type ControlBridgeOptions,
  type ControlLogEntry,
  type ControlLogQuery,
  type ControlSessionInfo,
} from "./control-bridge";
export {
  connectControlBridge,
  type ControlBridgeClientHandle,
  type ControlBridgeClientOptions,
  type ControlClientLogEntry,
  type ControlCommandContext,
  type ControlCommandHandler,
  type ControlStorageAreaName,
  type ControlStorageOperation,
} from "./control-client";
export {
  isTelemetryEnabled,
  setTelemetryEnabled,
  recordTelemetryEvent,
  getTelemetryStatus,
  clearTelemetry,
  type TelemetryEventRecord,
  type TelemetryState,
} from "./telemetry";
export { migrateWxtProject } from "./wxt-migrate";
export {
  defineBackground,
  defineContentScript,
  defineUnlistedScript,
  injectScript,
  createContentScriptContext,
  createShadowRootUi,
  createIntegratedUi,
  createIframeUi,
  MatchPattern,
  defineWxtPlugin,
  getEntrypoint,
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
export {
  defineBrowserAdapter,
  BrowserAdapterRegistry,
  BUILTIN_BROWSER_ADAPTERS,
  defaultAdapterRegistry,
  getCompatibilityMatrix,
  formatCompatMatrix,
  checkAdapterCompatibility,
  formatCompatCheckReport,
  type BrowserAdapter,
  type AdapterCapabilities,
  type AdapterCompatFinding,
  type AdapterEngine,
  type AdapterPlatform,
  type CapabilityStatus,
  type CompatCheckReport,
  type CompatibilityMatrixReport,
  type SupportTier,
} from "./adapters";
export {
  discoverDevices,
  installOnDevice,
  parseAdbDevicesOutput,
  parseHdcTargetsOutput,
  parseSimctlDevicesOutput,
  formatDevicesReport,
  formatDeviceInstallResult,
  scaffoldDiagnosticProbeExtension,
  type ConnectedDevice,
  type DeviceCommandRunner,
  type DeviceDiscoveryReport,
  type DeviceInstallOptions,
  type DeviceInstallResult,
  type DevicePlatform,
  type DiagnosticProbeResult,
} from "./devices";
export type * from "./types";
