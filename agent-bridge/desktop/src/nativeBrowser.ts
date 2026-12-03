import { invoke, isTauri } from "@tauri-apps/api/core";

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserStatus {
  url: string | null;
  title: string | null;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error: string | null;
}

export type BrowserHistory = "back" | "forward" | "reload";

export interface NativeBrowserApi {
  navigate(tabId: string, url: string): Promise<void>;
  history(tabId: string, action: BrowserHistory): Promise<void>;
  viewport(
    tabId: string | null,
    bounds: BrowserBounds | null,
    zoom: number,
  ): Promise<void>;
  close(tabId: string): Promise<void>;
  status(tabId: string): Promise<BrowserStatus>;
}

const desktopBrowser: NativeBrowserApi = {
  navigate: (tabId, url) => invoke("browser_navigate", { tabId, url }),
  history: (tabId, action) => invoke("browser_history", { tabId, action }),
  viewport: (tabId, bounds, zoom) =>
    invoke("browser_set_viewport", { tabId, bounds, zoom }),
  close: (tabId) => invoke("browser_close_tab", { tabId }),
  status: (tabId) => invoke("browser_status", { tabId }),
};

export const nativeBrowserApi = isTauri() ? desktopBrowser : null;
