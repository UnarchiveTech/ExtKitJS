export { addAlias, addDefine, addHook, addPlugin, assertOutputPath, emitFile, isDevelopment, mergeManifest } from "./modules";
export { defineConfig, defineExtkitModule, loadConfig, saveProjectDefaults, createExtkitLogger } from "./config";
export { buildExtension, buildTargets, deduplicateSharedCssChunks, findCaseMismatchImports, findAffectedExtensions, scopePluginToPasses } from "./build";
export { startDevServer, classifyDevChange } from "./dev";
export { auditExtension, generateReviewerNotes } from "./quality";
export { checkWxtProject } from "./quality/check-wxt";
export {
  compareBuildOutputs,
  inspectEntrypoint,
  verifyDeterministicBuild,
  type DeterministicBuildReport,
  type BuildParityReport,
  type EntrypointInspectResult,
} from "./quality/parity";
export {
  BrowserBinaryError,
  browserFamily,
  findBrowserExecutable,
  launchExtensionBrowser,
  resolveBrowserBinary,
  runExtension,
} from "./browsers/browser";
export { analytics, createAnalytics, type AnalyticsConfig, type AnalyticsProviderConfig, type AnalyticsClient } from "./analytics";
export { generateStorePublishWorkflow, type StorePublishWorkflowOptions } from "./publish";
export { ContentSecurityPolicy, explainManifestPermissions, resolveVendorManifestKeys } from "./build/manifest";
export { discoverEntrypoints } from "./build/entrypoints";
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
} from "./publish/pack";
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
} from "./quality/rehearsal";
export { initProject } from "./project/init";
export { inspectAgentTools } from "./runtime/webmcp";
export { handleMcpRequest, startMcpServer } from "./mcp/server";
export {
  prepareProject,
  createAutoImportsPlugin,
  createJsoncPlugin,
  createQueryImportsPlugin,
} from "./project/prepare";
export { storage } from "./storage";
export { collectUsedI18nKeys, pruneUnusedLocaleKeys } from "./build/assets";
export {
  browser,
  type BrowserApi,
  type BrowserApiAugmentation,
} from "./runtime/browser-api";
export { i18n } from "./runtime/i18n";
export { vuePlugin, sveltePlugin, tailwindPlugin, solidPlugin, unocssPlugin, packedLocalesPlugin } from "./frameworks";
export {
  fromVitePlugin,
  fromRollupPlugin,
  fromRolldownPlugin,
  fromEsbuildPlugin,
  fromUnplugin,
} from "./compat/vite-compat";
export { publishExtension } from "./publish";
export {
  registerRpcService,
  createRpcClient,
  registerMainWorldRpcRelay,
  createMainWorldRpcClient,
  registerRpcPort,
  createRpcPortClient,
} from "./runtime/rpc";
export { createRpcPlugin } from "./build/rpc-plugin";
export type { RpcPortChannel } from "./runtime/rpc";
export { registerRelayService, createRelayClient, RelayError } from "./runtime/relay";
export type { Remote, RemoteFrames, RelayOutcome, RelayTarget, RelayFramesOptions, RelayFailureKind } from "./runtime/relay";
export { WebDriverBiDiClient } from "./browsers/bidi";
export {
  createExtensionTestContext,
  createFakeStorage,
  createFakeBrowserApi,
  simulateServiceWorkerRestart,
} from "./testing";
export { splitShadowRootCss } from "./runtime/css";
export {
  convertSafariExtension,
  type SafariConvertOptions,
  type SafariConvertResult,
  type SafariConvertStage,
} from "./publish/safari";
export {
  isPlasmoProject,
  discoverPlasmoEntrypoints,
  migratePlasmoProject,
  parsePlasmoTargetSpec,
  readPlasmoTargets,
  detectPlasmoParcelrcWarning,
  detectPlasmoFeatureWarnings,
} from "./compat/plasmo";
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
  isToolboxProject,
  migrateBedframeProject,
  upgradeManifestMv2ToMv3,
  detectExtensionJsRspackWarning,
} from "./migrate/extensionjs-migrate";
export {
  startControlBridge,
  readControlSession,
  sendControlCommand,
  sendControlCommandToAll,
  listControlSessionBrowsers,
  getControlSessionPath,
  LogRingBuffer,
  type ControlAction,
  type ControlBridgeHandle,
  type ControlBridgeOptions,
  type ControlLogEntry,
  type ControlLogQuery,
  type ControlSessionInfo,
} from "./dev/control-bridge";
export {
  connectControlBridge,
  type ControlBridgeClientHandle,
  type ControlBridgeClientOptions,
  type ControlClientLogEntry,
  type ControlCommandContext,
  type ControlCommandHandler,
  type ControlStorageAreaName,
  type ControlStorageOperation,
} from "./runtime/control-client";
export {
  isTelemetryEnabled,
  setTelemetryEnabled,
  recordTelemetryEvent,
  getTelemetryStatus,
  clearTelemetry,
  type TelemetryEventRecord,
  type TelemetryState,
} from "./util/telemetry";
export { migrateWxtProject } from "./migrate/wxt-migrate";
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
} from "./runtime/runtime";
export {
  defineAgentTool,
  getAgentTools,
  executeAgentTool,
  unregisterAgentTool,
  provideAgentContext,
  clearAgentContext,
} from "./runtime/webmcp";
export { runDoctor, type DoctorCheck, type DoctorReport } from "./quality/doctor";
export {
  generateStoreListing,
  type LocalizedStoreListing,
  type StoreListingOptions,
  type StoreListingResult,
} from "./publish/listing";
export {
  launchTestExtension,
  type LaunchTestExtensionOptions,
  type TestExtensionHandle,
  type TestExtensionPage,
} from "./testing/runner";
export { runTestFiles, type RunTestFilesOptions, type RunTestFilesResult } from "./testing/parallel-runner";
export type { PageActionOptions, PageTarget, TestPageActions, TextPattern } from "./testing/page-actions";
export type { PageAssertions, PageExpectOptions } from "./testing/page-expect";
export type { MouseButton, TestKeyboard, TestMouse } from "./testing/real-input";
export type { FakeClockOptions, PageClock } from "./testing/fake-clock";
export type { NavigationOptions, TestPageNavigation, WaitForFunctionOptions } from "./testing/page-navigation";
export type { PageConsoleMessage, PageErrorInfo, TestPageEvents } from "./testing/page-events";
export type { TestExtensionClipboard } from "./testing/clipboard-helpers";
export type { StorageArea, TestExtensionStorage } from "./testing/storage-helpers";
export type { PermissionSet, TestExtensionPermissions } from "./testing/permissions-helpers";
export type { RouteHandle, RouteHandler, RoutePattern, RouteRequest, RouteResponse, RouteResult } from "./testing/network-routes";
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
  type AdapterEvidence,
  type EvidenceLevel,
  type AdapterCompatFinding,
  type AdapterEngine,
  type AdapterPlatform,
  type CapabilityStatus,
  type CompatCheckReport,
  type CompatibilityMatrixReport,
  type SupportTier,
} from "./browsers/adapters";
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
} from "./browsers/devices";
export type * from "./types";
export { migrateToolboxProject, resolveToolboxManifest } from "./migrate/toolbox-migrate";
export { migrateBoilerplateProject } from "./migrate/boilerplate-migrate";
export { migrateParcelProject } from "./migrate/parcel-migrate";
export {
  BrowserInstallError,
  browsersCacheDir,
  findManagedBrowser,
  installBrowser,
  listInstalledBrowsers,
} from "./browsers/install";
export { migrateRollupExtensionProject } from "./migrate/rollup-ext-migrate";
