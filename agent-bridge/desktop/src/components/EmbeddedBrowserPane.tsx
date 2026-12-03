import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  nativeBrowserApi,
  type BrowserBounds,
  type BrowserHistory,
  type BrowserStatus,
  type NativeBrowserApi,
} from "../nativeBrowser";
import { localWorkbenchApi, type WorkbenchApi } from "../workbenchApi";
import { Icon } from "./Icons";

type ViewportMode = "desktop" | "tablet" | "mobile";

interface BrowserTab {
  id: string;
  draftUrl: string;
  status: BrowserStatus | null;
  editing: boolean;
}

const PRESET_URLS = [
  "http://localhost:3000",
  "http://localhost:5173",
  "http://localhost:8080",
  "http://127.0.0.1:4173",
];

const VIEWPORTS = {
  desktop: { label: "桌面", size: null },
  tablet: { label: "平板", size: { width: 768, height: 1024 } },
  mobile: { label: "手机", size: { width: 390, height: 844 } },
} as const;

const createTab = (): BrowserTab => ({
  id: crypto.randomUUID(),
  draftUrl: "",
  status: null,
  editing: false,
});

function normalizeUrl(raw: string): string | null {
  const input = raw.trim();
  const loopback =
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?([/?#]|$)/i.test(input);
  const hasScheme =
    /^[a-z][a-z0-9+.-]*:/i.test(input) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(input);
  try {
    const url = new URL(
      hasScheme && !loopback
        ? input
        : `${loopback ? "http" : "https"}://${input}`,
    );
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

function tabTitle(tab: BrowserTab): string {
  if (tab.status?.title) return tab.status.title;
  if (tab.status?.url) return new URL(tab.status.url).host;
  return "新标签页";
}

function getViewport(
  rect: DOMRect,
  zoom: number,
  viewport: ViewportMode,
  rotated: boolean,
): { bounds: BrowserBounds; scale: number } | null {
  const left = Math.max(0, rect.left + 1);
  const top = Math.max(0, rect.top + 1);
  const width = Math.min(innerWidth, rect.right - 1) - left;
  const height = Math.min(innerHeight, rect.bottom - 1) - top;
  if (width < 2 || height < 2) return null;
  const selected = VIEWPORTS[viewport].size;
  if (!selected) {
    return { bounds: { x: left, y: top, width, height }, scale: zoom / 100 };
  }
  const viewportWidth = rotated ? selected.height : selected.width;
  const viewportHeight = rotated ? selected.width : selected.height;
  const scale = Math.min(
    zoom / 100,
    width / viewportWidth,
    height / viewportHeight,
  );
  if (scale < 0.1) return null;
  const frameWidth = viewportWidth * scale;
  const frameHeight = viewportHeight * scale;
  return {
    bounds: {
      x: left + (width - frameWidth) / 2,
      y: top + (height - frameHeight) / 2,
      width: frameWidth,
      height: frameHeight,
    },
    scale,
  };
}

export interface EmbeddedBrowserPaneProps {
  workbenchApi?: WorkbenchApi;
  browserApi?: NativeBrowserApi | null;
  visible?: boolean;
  onSendContextToChat?: (text: string) => void;
}

export function EmbeddedBrowserPane({
  workbenchApi = localWorkbenchApi,
  browserApi = nativeBrowserApi,
  visible = true,
  onSendContextToChat,
}: EmbeddedBrowserPaneProps) {
  const [initialTab] = useState(createTab);
  const [tabs, setTabs] = useState([initialTab]);
  const [activeId, setActiveId] = useState(initialTab.id);
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [rotated, setRotated] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [actionError, setActionError] = useState<string | null>(null);
  const visitedTabs = useRef(new Set<string>());
  const stage = useRef<HTMLDivElement>(null);
  const tabList = useRef<HTMLDivElement>(null);
  const ipcQueue = useRef<Promise<unknown>>(Promise.resolve());

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? tabs[0];
  const currentUrl = activeTab.status?.url;
  const pageError = activeTab.status?.error;
  const pageOpen = Boolean(currentUrl && !pageError);

  useLayoutEffect(() => {
    if (!visible) return;
    const list = tabList.current;
    const tab = list?.querySelector(".ws-browser-tab.active");
    if (!list || !tab) return;
    const tabBounds = tab.getBoundingClientRect();
    const listBounds = list.getBoundingClientRect();
    if (tabBounds.left < listBounds.left) {
      list.scrollLeft += tabBounds.left - listBounds.left;
    } else if (tabBounds.right > listBounds.right) {
      list.scrollLeft += tabBounds.right - listBounds.right;
    }
  }, [activeTab.id, currentUrl, tabs.length, visible]);

  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const result = ipcQueue.current.then(task, task);
    ipcQueue.current = result.catch(() => {});
    return result;
  }, []);

  const updateTab = useCallback(
    (id: string, update: (tab: BrowserTab) => BrowserTab) => {
      setTabs((items) => {
        const index = items.findIndex((tab) => tab.id === id);
        if (index === -1) return items;
        const tab = update(items[index]);
        if (tab === items[index]) return items;
        const next = items.slice();
        next[index] = tab;
        return next;
      });
    },
    [],
  );

  const refreshStatus = useCallback(
    async (id: string) => {
      if (!browserApi || !visitedTabs.current.has(id)) return;
      const status = await browserApi.status(id);
      updateTab(id, (tab) => {
        const prev = tab.status;
        if (
          prev &&
          (Object.keys(status) as Array<keyof BrowserStatus>).every(
            (key) => prev[key] === status[key],
          )
        ) {
          return tab;
        }
        return {
          ...tab,
          status,
          draftUrl: tab.editing ? tab.draftUrl : (status.url ?? ""),
        };
      });
    },
    [browserApi, updateTab],
  );

  useEffect(() => {
    if (!browserApi || !visible) return;
    let pending = false;
    const timer = window.setInterval(() => {
      if (pending) return;
      pending = true;
      void refreshStatus(activeTab.id)
        .catch(() => {})
        .finally(() => {
          pending = false;
        });
    }, 300);
    return () => window.clearInterval(timer);
  }, [activeTab.id, browserApi, refreshStatus, visible]);

  useLayoutEffect(() => {
    if (!browserApi) return;
    const node = stage.current;
    if (!node) return;
    let frame = 0;
    let previous = "";
    const sync = () => {
      const geometry =
        visible &&
        pageOpen &&
        document.visibilityState !== "hidden" &&
        node.getClientRects().length > 0
          ? getViewport(node.getBoundingClientRect(), zoom, viewport, rotated)
          : null;
      const args = geometry
        ? ([activeTab.id, geometry.bounds, geometry.scale] as const)
        : ([null, null, 1] as const);
      const update = JSON.stringify(args);
      if (previous === update) return;
      previous = update;
      void enqueue(() => browserApi.viewport(args[0], args[1], args[2])).catch(
        () => {},
      );
    };
    const requestSync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    };
    sync();
    if (!visible || !pageOpen) return;
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(requestSync);
    observer?.observe(node);
    window.addEventListener("resize", requestSync);
    window.addEventListener("scroll", requestSync, true);
    document.addEventListener("visibilitychange", sync);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", requestSync);
      window.removeEventListener("scroll", requestSync, true);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [
    activeTab.id,
    browserApi,
    enqueue,
    pageOpen,
    rotated,
    viewport,
    visible,
    zoom,
  ]);

  useEffect(() => {
    const created = visitedTabs.current;
    return () => {
      if (!browserApi || created.size === 0) return;
      const ids = [...created];
      created.clear();
      void enqueue(async () => {
        await browserApi.viewport(null, null, 1).catch(() => {});
        await Promise.allSettled(ids.map((id) => browserApi.close(id)));
      });
    };
  }, [browserApi, enqueue]);

  const report = (error: unknown) =>
    setActionError(
      typeof error === "string"
        ? error
        : error instanceof Error
          ? error.message
          : "浏览器操作失败，请重试。",
    );

  const navigate = (rawUrl: string) => {
    if (!browserApi || !rawUrl.trim()) return;
    const url = normalizeUrl(rawUrl);
    if (!url) {
      setActionError("请输入不含登录凭据的 HTTP 或 HTTPS 地址。");
      return;
    }
    const { id } = activeTab;
    setActionError(null);
    updateTab(id, (tab) => ({ ...tab, draftUrl: url, editing: false }));
    visitedTabs.current.add(id);
    void enqueue(async () => {
      await browserApi.navigate(id, url);
      await refreshStatus(id);
    }).catch(report);
  };

  const travel = (action: BrowserHistory) => {
    if (!browserApi) return;
    setActionError(null);
    void enqueue(async () => {
      await browserApi.history(activeTab.id, action);
      await refreshStatus(activeTab.id);
    }).catch(report);
  };

  const activate = (id: string) => {
    setActionError(null);
    setActiveId(id);
    void refreshStatus(id).catch(report);
  };

  const addTab = () => {
    const tab = createTab();
    setTabs((current) => [...current, tab]);
    activate(tab.id);
  };

  const closeTab = (id: string) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    let next = tabs.filter((tab) => tab.id !== id);
    if (!next.length) next = [createTab()];
    setTabs(next);
    if (id === activeId) activate(next[Math.min(index, next.length - 1)].id);
    if (browserApi) {
      void enqueue(async () => {
        if (!visitedTabs.current.has(id)) return;
        await browserApi.close(id);
        visitedTabs.current.delete(id);
      }).catch(report);
    }
  };

  return (
    <div className="ws-browser-pane" aria-label="内置浏览器预览">
      <div className="ws-browser-tabbar" role="group" aria-label="浏览器标签">
        <div ref={tabList} className="ws-browser-tabstrip">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={`ws-browser-tab${tab.id === activeTab.id ? " active" : ""}`}
            >
              <button
                type="button"
                className="ws-browser-tab-btn"
                aria-pressed={tab.id === activeTab.id}
                title={tab.status?.url ?? "新标签页"}
                onClick={() => activate(tab.id)}
              >
                <span>{tabTitle(tab)}</span>
              </button>
              <button
                type="button"
                className="ws-browser-tab-close"
                aria-label={`关闭 ${tabTitle(tab)}`}
                onClick={() => closeTab(tab.id)}
              >
                <Icon name="close" size={9} />
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="ws-icon-btn xs"
          aria-label="新建浏览器标签"
          title="新建标签页"
          disabled={tabs.length >= 20}
          onClick={addTab}
        >
          <Icon name="plus" size={11} />
        </button>
      </div>

      <form
        className="ws-browser-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          navigate(activeTab.draftUrl);
        }}
      >
        <button
          type="button"
          className="ws-icon-btn sm ws-browser-back"
          aria-label="返回上一页"
          title="返回上一页"
          disabled={!activeTab.status?.canGoBack}
          onClick={() => travel("back")}
        >
          <Icon name="chevron" size={12} />
        </button>
        <button
          type="button"
          className="ws-icon-btn sm"
          aria-label="前往下一页"
          title="前往下一页"
          disabled={!activeTab.status?.canGoForward}
          onClick={() => travel("forward")}
        >
          <Icon name="chevron" size={12} />
        </button>
        <button
          type="button"
          className="ws-icon-btn sm"
          aria-label="刷新页面"
          title="刷新"
          disabled={!currentUrl}
          onClick={() => travel("reload")}
        >
          <Icon name="refresh" size={12} />
        </button>
        <input
          className="ws-browser-url"
          aria-label="浏览器地址栏"
          placeholder="输入地址，如 localhost:5173"
          value={activeTab.draftUrl}
          disabled={!browserApi}
          onChange={(event) => {
            const draftUrl = event.target.value;
            updateTab(activeTab.id, (tab) => ({
              ...tab,
              draftUrl,
              editing: true,
            }));
          }}
        />
        {currentUrl && (
          <>
            {onSendContextToChat && (
              <button
                type="button"
                className="ws-icon-btn sm"
                title="将当前预览链接加入对话草稿"
                aria-label="添加到对话草稿"
                onClick={() =>
                  onSendContextToChat(
                    `当前预览页面：${currentUrl}（视口：${VIEWPORTS[viewport].label}）\n`,
                  )
                }
              >
                <Icon name="chat" size={12} />
              </button>
            )}
            <button
              type="button"
              className="ws-icon-btn sm"
              title="在系统默认浏览器打开"
              aria-label="在外部浏览器打开"
              onClick={() =>
                void workbenchApi.openExternalUrl(currentUrl).catch(report)
              }
            >
              <Icon name="external" size={12} />
            </button>
          </>
        )}
      </form>

      <div className="ws-browser-viewport-bar">
        <div className="ws-browser-vp-group" role="group" aria-label="设备视口">
          {(Object.keys(VIEWPORTS) as ViewportMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`ws-browser-vp-btn${viewport === mode ? " active" : ""}`}
              aria-pressed={viewport === mode}
              onClick={() => setViewport(mode)}
            >
              {VIEWPORTS[mode].label}
            </button>
          ))}
        </div>
        <div className="ws-browser-vp-group">
          {viewport !== "desktop" && (
            <button
              type="button"
              className={`ws-browser-vp-btn${rotated ? " active" : ""}`}
              title="切换横竖屏"
              aria-pressed={rotated}
              onClick={() => setRotated((value) => !value)}
            >
              {rotated ? "横屏" : "竖屏"}
            </button>
          )}
          <select
            className="ws-rp-inline-select"
            aria-label="缩放比例"
            value={zoom}
            onChange={(event) => setZoom(Number(event.target.value))}
          >
            <option value={75}>75%</option>
            <option value={100}>100%</option>
            <option value={125}>125%</option>
          </select>
        </div>
        {activeTab.status?.loading && (
          <span className="subtle" role="status">
            加载中…
          </span>
        )}
      </div>
      {actionError && (
        <p className="ws-browser-error" role="alert">
          {actionError}
        </p>
      )}

      <div ref={stage} className="ws-browser-stage" aria-label="网页视口">
        {pageError ? (
          <div className="ws-browser-landing">
            <p className="ws-browser-landing-title">无法加载网页</p>
            <p className="subtle" role="alert">
              {pageError}
            </p>
            <button
              className="ws-browser-preset-btn"
              type="button"
              onClick={() => travel("reload")}
            >
              重试
            </button>
          </div>
        ) : (
          !currentUrl && (
            <div className="ws-browser-landing">
              <p className="ws-browser-landing-title">打开网页</p>
              <p className="subtle">
                {browserApi
                  ? "输入本地开发服务或网页地址。"
                  : "网页预览需要 ArcLink 桌面应用。"}
              </p>
              {browserApi && (
                <div className="ws-browser-presets">
                  {PRESET_URLS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className="ws-browser-preset-btn"
                      onClick={() => navigate(preset)}
                    >
                      {preset.replace(/^https?:\/\//, "")}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        )}
      </div>
    </div>
  );
}
