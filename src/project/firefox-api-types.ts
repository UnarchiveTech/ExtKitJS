// Types for the WebExtension APIs that only Firefox has (`@types/chrome` describes Chrome's). They are written into `.extkit/types/extkit-browser.d.ts`, so
// `browser.sidebarAction`, `browser.menus` and the others from `extkitjs/client` are typed. Only the commonly used parts are listed; they follow MDN's
// "Browser support" pages for these APIs. In Chrome these APIs do not exist: use them in code that runs in Firefox, or check for them first.

/** The text of the declarations (inside `.d.ts` of a project). */
export const FIREFOX_API_TYPES = `
interface ExtkitFxEvent<F extends (...args: never[]) => unknown> {
  addListener(callback: F): void;
  removeListener(callback: F): void;
  hasListener(callback: F): boolean;
}
type ExtkitFxImage = string | Record<string, string>;
interface ExtkitFxMenuClick {
  menuItemId: number | string;
  parentMenuItemId?: number | string;
  modifiers: string[];
  button?: number;
  checked?: boolean;
  wasChecked?: boolean;
  editable: boolean;
  linkUrl?: string;
  linkText?: string;
  srcUrl?: string;
  pageUrl?: string;
  frameUrl?: string;
  frameId?: number;
  selectionText?: string;
  mediaType?: string;
  targetElementId?: number;
  bookmarkId?: string;
  viewType?: string;
}
interface ExtkitFxMenuProperties {
  id?: string;
  type?: "normal" | "checkbox" | "radio" | "separator";
  title?: string;
  checked?: boolean;
  contexts?: string[];
  enabled?: boolean;
  visible?: boolean;
  parentId?: number | string;
  command?: "_execute_browser_action" | "_execute_page_action" | "_execute_sidebar_action";
  documentUrlPatterns?: string[];
  targetUrlPatterns?: string[];
  viewTypes?: string[];
  icons?: Record<string, string>;
  onclick?: (info: ExtkitFxMenuClick, tab: chrome.tabs.Tab) => void;
}
interface ExtkitFxTheme {
  colors?: Record<string, string | [number, number, number] | null>;
  images?: Record<string, string | string[] | null>;
  properties?: Record<string, string | string[] | null>;
}
interface ExtkitFxContextualIdentity {
  cookieStoreId: string;
  color: string;
  colorCode: string;
  icon: string;
  iconUrl: string;
  name: string;
}
interface ExtkitFirefoxApi {
  sidebarAction: {
    open(): Promise<void>;
    close(): Promise<void>;
    toggle(): Promise<void>;
    isOpen(details: { windowId?: number }): Promise<boolean>;
    setPanel(details: { panel: string | null; tabId?: number; windowId?: number }): Promise<void>;
    getPanel(details: { tabId?: number; windowId?: number }): Promise<string>;
    setTitle(details: { title: string | null; tabId?: number; windowId?: number }): Promise<void>;
    getTitle(details: { tabId?: number; windowId?: number }): Promise<string>;
    setIcon(details: { path?: ExtkitFxImage; imageData?: unknown; tabId?: number; windowId?: number }): Promise<void>;
  };
  menus: {
    create(properties: ExtkitFxMenuProperties, callback?: () => void): number | string;
    update(id: number | string, properties: Omit<ExtkitFxMenuProperties, "id">): Promise<void>;
    remove(id: number | string): Promise<void>;
    removeAll(): Promise<void>;
    refresh(): Promise<void>;
    overrideContext(options: { context: "all" | "bookmark" | "tab"; bookmarkId?: string; showDefaults?: boolean; tabId?: number }): void;
    getTargetElement(targetElementId: number): Element | null;
    ACTION_MENU_TOP_LEVEL_LIMIT: number;
    onClicked: ExtkitFxEvent<(info: ExtkitFxMenuClick, tab?: chrome.tabs.Tab) => void>;
    onShown: ExtkitFxEvent<(info: ExtkitFxMenuClick & { contexts: string[]; menuIds: Array<number | string> }, tab: chrome.tabs.Tab) => void>;
    onHidden: ExtkitFxEvent<() => void>;
  };
  theme: {
    getCurrent(windowId?: number): Promise<ExtkitFxTheme>;
    update(windowId: number, theme: ExtkitFxTheme): Promise<void>;
    update(theme: ExtkitFxTheme): Promise<void>;
    reset(windowId?: number): Promise<void>;
    onUpdated: ExtkitFxEvent<(updateInfo: { theme: ExtkitFxTheme; windowId?: number }) => void>;
  };
  contextualIdentities: {
    get(cookieStoreId: string): Promise<ExtkitFxContextualIdentity>;
    query(details: { name?: string }): Promise<ExtkitFxContextualIdentity[]>;
    create(details: { name: string; color: string; icon: string }): Promise<ExtkitFxContextualIdentity>;
    update(cookieStoreId: string, details: { name?: string; color?: string; icon?: string }): Promise<ExtkitFxContextualIdentity>;
    remove(cookieStoreId: string): Promise<ExtkitFxContextualIdentity>;
  };
  find: {
    find(query: string, params?: { tabId?: number; caseSensitive?: boolean; entireWord?: boolean; includeRangeData?: boolean; includeRectData?: boolean }): Promise<{ count: number; rangeData?: unknown[]; rectData?: unknown[] }>;
    highlightResults(params?: { rangeIndex?: number; tabId?: number; noScroll?: boolean }): Promise<void>;
    removeHighlighting(tabId?: number): Promise<void>;
  };
  tabs: {
    hide(tabIds: number | number[]): Promise<number[]>;
    show(tabIds: number | number[]): Promise<void>;
    toggleReaderMode(tabId?: number): Promise<void>;
    warmup(tabId: number): Promise<void>;
  };
  runtime: {
    getBrowserInfo(): Promise<{ name: string; vendor: string; version: string; buildID: string }>;
  };
}
`;
