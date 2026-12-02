import arclinkIcon from "./assets/arclink-icon.svg";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { controllerBridge, type ControllerBridge } from "./controllerBridge";
import type {
  ControllerDevice,
  ControllerDeviceEvent,
  DeviceRelayUpdate,
  WorkspaceFocusPayload,
} from "./controllerTypes";
import type { ManagedProject, ManagedThread } from "./types";
import { Icon } from "./components/Icons";
import { ConfirmDialog } from "./components/Common";
import { ConsoleChat } from "./components/ConsoleChat";
import { DeviceRelayDialog } from "./components/DeviceRelayDialog";
import { RemoteFolderPicker } from "./components/RemoteFolderPicker";

interface WorkspaceTab {
  id: string;
  deviceId: string;
  projectId: string;
  threadId: string;
  label: string;
  projectName: string;
  status: string;
}

type ModalKind = null | "project" | "thread" | "pair" | "palette";

const newId = () => crypto.randomUUID();
const providerLabel = (p: string) =>
  p === "claude" ? "Claude" : p === "codex" ? "Codex" : p;
const isActiveStatus = (s: string) =>
  ["queued", "starting", "running", "waiting_approval"].includes(s);

function formatPairCode(raw: string): string {
  const clean = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
  return clean.length > 3 ? `${clean.slice(0, 3)}-${clean.slice(3)}` : clean;
}

function deviceStatusTone(state: ControllerDevice["state"]): string {
  if (state === "connected") return "online";
  if (state === "connecting") return "connecting";
  if (state === "failed") return "error";
  return "offline";
}

function deviceStatusLabel(device: ControllerDevice): string {
  if (device.state === "connected") {
    return device.path_kind === "direct"
      ? "直连"
      : device.path_kind === "relay"
        ? "中继"
        : "在线";
  }
  if (device.state === "connecting") return "连接中";
  if (device.state === "failed") return "连接失败";
  return "离线";
}

function normalizeErrorMessage(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return typeof error === "string" ? error : "操作失败，请重试。";
}

export function WorkspaceApp({
  api = controllerBridge,
  initialDeviceId = "",
  initialProjectId = "",
  initialThreadId = "",
  preview = false,
}: {
  api?: ControllerBridge;
  initialDeviceId?: string;
  initialProjectId?: string;
  initialThreadId?: string;
  preview?: boolean;
}) {
  const [devices, setDevices] = useState<ControllerDevice[]>([]);
  const [deviceId, setDeviceId] = useState(initialDeviceId);
  const [projects, setProjects] = useState<ManagedProject[]>([]);
  const [projectId, setProjectId] = useState(initialProjectId);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>(
    initialProjectId ? { [initialProjectId]: true } : {},
  );
  const [threadsByProject, setThreadsByProject] = useState<
    Record<string, ManagedThread[]>
  >({});
  const [tabs, setTabs] = useState<WorkspaceTab[]>([]);
  const [activeTabId, setActiveTabId] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [search, setSearch] = useState("");
  const [claudeSupported, setClaudeSupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Modals
  const [modal, setModal] = useState<ModalKind>(null);
  const [removeTarget, setRemoveTarget] = useState<ControllerDevice | null>(
    null,
  );
  const [relayTarget, setRelayTarget] = useState<ControllerDevice | null>(null);
  const [relayBusy, setRelayBusy] = useState(false);
  const [relayError, setRelayError] = useState<string | null>(null);

  // Create project modal state
  const [browsingDir, setBrowsingDir] = useState(false);
  const [newProjectPath, setNewProjectPath] = useState("");
  const [newProjectName, setNewProjectName] = useState("");
  const autoProjectName = useRef("");

  // Create thread modal state
  const [threadModalProjectId, setThreadModalProjectId] = useState("");
  const [newThreadTitle, setNewThreadTitle] = useState("");
  const [newThreadProvider, setNewThreadProvider] = useState("codex");

  // Pair modal state
  const [pairMode, setPairMode] = useState<"code" | "json">("code");
  const [pairText, setPairText] = useState("");
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);

  // Quick palette state
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteIndex, setPaletteIndex] = useState(0);

  // Pending initial/focused thread auto-open
  const pendingFocus = useRef<{
    deviceId?: string;
    projectId?: string;
    threadId?: string;
  } | null>(
    initialDeviceId || initialProjectId || initialThreadId
      ? {
          deviceId: initialDeviceId || undefined,
          projectId: initialProjectId || undefined,
          threadId: initialThreadId || undefined,
        }
      : null,
  );

  const device = devices.find((d) => d.device_id === deviceId);
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const activeProject =
    projects.find((p) => p.id === (activeTab?.projectId ?? projectId)) ?? null;
  const pairReady =
    pairMode === "code"
      ? pairText.replace(/[^A-Z0-9]/g, "").length === 6
      : pairText.trim().length > 0;

  const openTab = useCallback(
    (
      targetDeviceId: string,
      targetProjectId: string,
      targetThreadId: string,
      label?: string,
      status = "idle",
    ) => {
      setTabs((prev) => {
        const existing = prev.find(
          (t) =>
            t.deviceId === targetDeviceId && t.threadId === targetThreadId,
        );
        if (existing) {
          setActiveTabId(existing.id);
          return prev;
        }
        const projectName =
          projects.find((p) => p.id === targetProjectId)?.name ?? "";
        const id = newId();
        setActiveTabId(id);
        return [
          ...prev,
          {
            id,
            deviceId: targetDeviceId,
            projectId: targetProjectId,
            threadId: targetThreadId,
            label: label ?? "对话",
            projectName,
            status,
          },
        ];
      });
      setProjectId(targetProjectId);
      setExpandedProjects((prev) => ({ ...prev, [targetProjectId]: true }));
    },
    [projects],
  );

  const closeTab = useCallback(
    (tabId: string) => {
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        const next = prev.filter((t) => t.id !== tabId);
        if (activeTabId === tabId) {
          const fallback = next[Math.min(idx, next.length - 1)];
          setActiveTabId(fallback?.id ?? "");
        }
        return next;
      });
    },
    [activeTabId],
  );

  const loadThreadsForProject = useCallback(
    async (targetDeviceId: string, targetProjectId: string) => {
      if (!targetDeviceId || !targetProjectId) return;
      try {
        const list = await api.listThreads(targetDeviceId, targetProjectId);
        setThreadsByProject((prev) => ({ ...prev, [targetProjectId]: list }));
        if (
          pendingFocus.current?.threadId &&
          pendingFocus.current.projectId === targetProjectId
        ) {
          const targetId = pendingFocus.current.threadId;
          const found = list.find((t) => t.id === targetId);
          pendingFocus.current = null;
          openTab(
            targetDeviceId,
            targetProjectId,
            targetId,
            found?.title ?? "对话",
            found?.status ?? "idle",
          );
        }
      } catch (e) {
        setError(normalizeErrorMessage(e));
      }
    },
    [api, openTab],
  );

  // --- subscribe to focus handoff from menubar popover ---
  useEffect(() => {
    let unsub: (() => void) | undefined;
    void api
      .subscribeWorkspaceFocus((payload: WorkspaceFocusPayload) => {
        const nextDevice = payload.device_id ?? "";
        const nextProject = payload.project_id ?? "";
        const nextThread = payload.thread_id ?? "";
        pendingFocus.current = {
          deviceId: nextDevice || undefined,
          projectId: nextProject || undefined,
          threadId: nextThread || undefined,
        };
        if (nextDevice) setDeviceId(nextDevice);
        if (nextProject) {
          setProjectId(nextProject);
          setExpandedProjects((prev) => ({ ...prev, [nextProject]: true }));
          if (nextDevice) {
            void api
              .listProjects(nextDevice)
              .then((list) => setProjects(list))
              .catch(() => {});
            void loadThreadsForProject(nextDevice, nextProject);
          }
        }
      })
      .then((fn) => {
        unsub = fn;
      });
    return () => unsub?.();
  }, [api, loadThreadsForProject]);

  // --- load devices + live state events ---
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const list = await api.listDevices();
        if (cancelled) return;
        setDevices(list);
        setDeviceId((prev) => {
          const preferred = pendingFocus.current?.deviceId;
          if (preferred && list.some((d) => d.device_id === preferred)) {
            return preferred;
          }
          if (prev && list.some((d) => d.device_id === prev)) return prev;
          return list[0]?.device_id ?? "";
        });
      } catch (e) {
        if (!cancelled) setError(normalizeErrorMessage(e));
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    let unsub: (() => void) | undefined;
    void api
      .subscribe((event: ControllerDeviceEvent) => {
        setDevices((prev) =>
          prev.map((d) =>
            d.device_id === event.device_id
              ? {
                  ...d,
                  state: event.state as ControllerDevice["state"],
                  path_kind:
                    (event.path_kind as ControllerDevice["path_kind"]) ??
                    d.path_kind,
                }
              : d,
          ),
        );
      })
      .then((fn) => {
        unsub = fn;
      });
    return () => {
      cancelled = true;
      clearInterval(timer);
      unsub?.();
    };
  }, [api]);

  // --- load projects when device changes ---
  useEffect(() => {
    let cancelled = false;
    setProjects([]);
    setThreadsByProject({});
    if (!deviceId) {
      setProjectId("");
      return;
    }
    const load = async () => {
      try {
        const list = await api.listProjects(deviceId);
        if (cancelled) return;
        setProjects(list);
        setProjectId((prev) => {
          const preferred = pendingFocus.current?.projectId;
          if (preferred && list.some((p) => p.id === preferred)) {
            setExpandedProjects((e) => ({ ...e, [preferred]: true }));
            return preferred;
          }
          if (prev && list.some((p) => p.id === prev)) return prev;
          const first = list[0]?.id ?? "";
          if (first) {
            setExpandedProjects((e) =>
              Object.keys(e).length ? e : { [first]: true },
            );
          }
          return first;
        });
      } catch (e) {
        if (!cancelled) setError(normalizeErrorMessage(e));
      }
    };
    void load();
    void api
      .describeEnvironment(deviceId)
      .then((env) => {
        if (!cancelled) {
          setClaudeSupported(env.capabilities.includes("managed_claude_v1"));
        }
      })
      .catch(() => {});
    const timer = setInterval(() => void load(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, deviceId]);

  // --- load & poll threads for expanded projects ---
  const expandedIds = useMemo(
    () =>
      projects
        .filter((p) => expandedProjects[p.id])
        .map((p) => p.id)
        .join(","),
    [expandedProjects, projects],
  );

  useEffect(() => {
    if (!deviceId || !expandedIds) return;
    const ids = expandedIds.split(",").filter(Boolean);
    const loadAll = () => {
      for (const pid of ids) {
        void loadThreadsForProject(deviceId, pid);
      }
    };
    loadAll();
    const timer = setInterval(loadAll, 4000);
    return () => clearInterval(timer);
  }, [deviceId, expandedIds, loadThreadsForProject]);

  // --- open modal helpers ---
  const openCreateProjectModal = useCallback(() => {
    setBrowsingDir(false);
    setNewProjectPath("");
    setNewProjectName("");
    autoProjectName.current = "";
    setModal("project");
  }, []);

  const openCreateThreadModal = useCallback(
    (targetProjectId?: string) => {
      const pid = targetProjectId || projectId || projects[0]?.id || "";
      if (!pid) {
        openCreateProjectModal();
        return;
      }
      setThreadModalProjectId(pid);
      setNewThreadTitle("");
      setModal("thread");
    },
    [openCreateProjectModal, projectId, projects],
  );

  const openPairModal = useCallback(() => {
    setPairMode("code");
    setPairText("");
    setPairError(null);
    setModal("pair");
  }, []);

  const openPalette = useCallback(() => {
    setPaletteQuery("");
    setPaletteIndex(0);
    setModal("palette");
  }, []);

  // --- global keyboard shortcuts (Moshi-style) ---
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const meta = event.metaKey || event.ctrlKey;
      if (meta && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (modal === "palette") setModal(null);
        else openPalette();
        return;
      }
      if (meta && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }
      if (meta && event.shiftKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        if (deviceId) openCreateProjectModal();
        return;
      }
      if (meta && !event.shiftKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        if (deviceId) openCreateThreadModal();
        return;
      }
      if (meta && event.key.toLowerCase() === "w" && activeTabId && !modal) {
        event.preventDefault();
        closeTab(activeTabId);
        return;
      }
      if (meta && /^[1-9]$/.test(event.key) && !modal) {
        const idx = Number(event.key) - 1;
        if (tabs[idx]) {
          event.preventDefault();
          setActiveTabId(tabs[idx].id);
        }
        return;
      }
      if (event.key === "Escape" && modal && !browsingDir && !removeTarget && !relayTarget) {
        event.preventDefault();
        setModal(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeTabId,
    browsingDir,
    closeTab,
    deviceId,
    modal,
    openCreateProjectModal,
    openCreateThreadModal,
    openPalette,
    relayTarget,
    removeTarget,
    tabs,
  ]);

  // --- actions ---
  const runAction = useCallback(
    async (op: () => Promise<unknown>) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        await op();
      } catch (e) {
        setError(normalizeErrorMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [busy],
  );

  const handleSelectRemoteDir = useCallback(
    (selectedPath: string) => {
      setNewProjectPath(selectedPath);
      const base =
        selectedPath.replace(/\/+$/, "").split("/").filter(Boolean).pop() ?? "";
      if (
        base &&
        (!newProjectName.trim() || newProjectName === autoProjectName.current)
      ) {
        setNewProjectName(base);
        autoProjectName.current = base;
      }
      setBrowsingDir(false);
    },
    [newProjectName],
  );

  const handleSaveDeviceRelay = useCallback(
    async (update: DeviceRelayUpdate) => {
      if (!relayTarget || relayBusy) return;
      setRelayBusy(true);
      setRelayError(null);
      try {
        const updated = await api.updateDeviceRelay(relayTarget.device_id, update);
        setDevices((prev) =>
          prev.map((d) =>
            d.device_id === updated.device_id
              ? { ...d, relay_url: updated.relay_url, state: updated.state, detail: null }
              : d,
          ),
        );
        setRelayTarget(null);
      } catch (e) {
        setRelayError(normalizeErrorMessage(e));
      } finally {
        setRelayBusy(false);
      }
    },
    [api, relayBusy, relayTarget],
  );

  const handleCreateProject = async () => {
    if (!deviceId || !newProjectPath.trim() || !newProjectName.trim()) return;
    await runAction(async () => {
      const created = await api.createProject(
        deviceId,
        newId(),
        newProjectPath.trim(),
        newProjectName.trim(),
      );
      const list = await api.listProjects(deviceId);
      setProjects(list);
      setProjectId(created.id);
      setExpandedProjects((prev) => ({ ...prev, [created.id]: true }));
      setModal(null);
      setNewProjectPath("");
      setNewProjectName("");
      autoProjectName.current = "";
    });
  };

  const handleCreateThread = async () => {
    const pid = threadModalProjectId || projectId;
    if (!deviceId || !pid) return;
    await runAction(async () => {
      const created = await api.createThread(
        deviceId,
        newId(),
        pid,
        newThreadProvider,
        newThreadTitle.trim() || "新对话",
      );
      const list = await api.listThreads(deviceId, pid);
      setThreadsByProject((prev) => ({ ...prev, [pid]: list }));
      setModal(null);
      setNewThreadTitle("");
      openTab(deviceId, pid, created.id, created.title, created.status);
    });
  };

  const handlePair = async () => {
    if (pairBusy || !pairReady) return;
    setPairBusy(true);
    setPairError(null);
    try {
      const paired =
        pairMode === "code"
          ? await api.pairByCode(pairText.trim())
          : await api.pair(pairText.trim());
      const list = await api.listDevices();
      setDevices(list);
      setDeviceId(paired.device_id || list[list.length - 1]?.device_id || "");
      setPairText("");
      setModal(null);
    } catch (e) {
      setPairError(normalizeErrorMessage(e));
    } finally {
      setPairBusy(false);
    }
  };

  const handleRemoveDevice = async () => {
    if (!removeTarget) return;
    const targetId = removeTarget.device_id;
    await runAction(async () => {
      await api.removeDevice(targetId);
      const list = await api.listDevices();
      setDevices(list);
      setRemoveTarget(null);
      setTabs((prev) => prev.filter((t) => t.deviceId !== targetId));
      if (deviceId === targetId) {
        setDeviceId(list[0]?.device_id ?? "");
      }
    });
  };

  // --- filtered tree ---
  const query = search.trim().toLowerCase();
  const filteredProjects = useMemo(() => {
    if (!query) return projects;
    return projects.filter((p) => {
      if (
        p.name.toLowerCase().includes(query) ||
        p.canonical_root.toLowerCase().includes(query)
      ) {
        return true;
      }
      const list = threadsByProject[p.id] ?? [];
      return list.some((t) => t.title.toLowerCase().includes(query));
    });
  }, [projects, query, threadsByProject]);

  // --- quick palette items ---
  const paletteItems = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    const items: Array<{
      id: string;
      kind: "action" | "project" | "thread";
      title: string;
      subtitle: string;
      run: () => void;
    }> = [];
    if (deviceId) {
      items.push({
        id: "act-new-thread",
        kind: "action",
        title: "新建对话",
        subtitle: activeProject
          ? `在 ${activeProject.name} 中开始新会话`
          : "选择一个项目并开始对话",
        run: () => openCreateThreadModal(),
      });
      items.push({
        id: "act-new-project",
        kind: "action",
        title: "新建项目（选择远程目录）",
        subtitle: device ? `在 ${device.name} 上添加目录` : "添加远程目录",
        run: () => openCreateProjectModal(),
      });
    }
    items.push({
      id: "act-pair",
      kind: "action",
      title: "配对远程 Mac",
      subtitle: "通过 6 位配对码或邀请 JSON 添加设备",
      run: () => openPairModal(),
    });
    for (const p of projects) {
      items.push({
        id: `proj-${p.id}`,
        kind: "project",
        title: p.name,
        subtitle: p.canonical_root,
        run: () => {
          setProjectId(p.id);
          setExpandedProjects((prev) => ({ ...prev, [p.id]: true }));
          setModal(null);
        },
      });
      for (const t of threadsByProject[p.id] ?? []) {
        items.push({
          id: `thread-${t.id}`,
          kind: "thread",
          title: t.title,
          subtitle: `${p.name} · ${providerLabel(t.provider_id)}`,
          run: () => {
            openTab(deviceId, p.id, t.id, t.title, t.status);
            setModal(null);
          },
        });
      }
    }
    if (!q) return items;
    return items.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        i.subtitle.toLowerCase().includes(q),
    );
  }, [
    activeProject,
    device,
    deviceId,
    openCreateProjectModal,
    openCreateThreadModal,
    openPairModal,
    openTab,
    paletteQuery,
    projects,
    threadsByProject,
  ]);

  return (
    <div className="ws-shell">
      {preview && <div className="preview-label">工作台预览 · 示例数据</div>}

      {/* Unified macOS titlebar */}
      <header className="ws-titlebar" data-tauri-drag-region>
        <div className="ws-titlebar-left">
          <button
            type="button"
            className="icon-button ws-drag-exempt"
            aria-label={sidebarOpen ? "折叠侧栏" : "展开侧栏"}
            title={sidebarOpen ? "折叠侧栏 (⌘B)" : "展开侧栏 (⌘B)"}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <Icon name="sidebar" size={15} />
          </button>
          <div className="ws-brand">
            <span className="ws-brand-logo">
              <img src={arclinkIcon} width={18} height={18} alt="" />
            </span>
            <span className="ws-brand-name">ArcLink</span>
          </div>
          {device && activeProject && (
            <div className="ws-breadcrumb">
              <span className="ws-breadcrumb-sep">/</span>
              <span className="ws-breadcrumb-device">{device.name}</span>
              <span className="ws-breadcrumb-sep">:</span>
              <span className="ws-breadcrumb-project">{activeProject.name}</span>
            </div>
          )}
        </div>
        <div className="ws-titlebar-right ws-drag-exempt">
          {device && (
            <span
              className={`status-pill ${deviceStatusTone(device.state)}`}
              title={device.name}
            >
              <span className={`status-dot ${deviceStatusTone(device.state)}`} />
              {deviceStatusLabel(device)}
            </span>
          )}
          <button
            type="button"
            className="ws-kbd-trigger"
            onClick={openPalette}
            title="快速切换 (⌘K)"
          >
            <Icon name="search" size={12} />
            <span>快速切换</span>
            <kbd>⌘K</kbd>
          </button>
        </div>
      </header>

      {/* Main split: Sidebar + Canvas */}
      <div className="ws-body">
        {sidebarOpen && (
          <aside className="ws-sidebar" aria-label="工作区侧栏">
            <div className="ws-sidebar-top">
              <div className="ws-search">
                <Icon name="search" size={13} />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索项目或对话…"
                  aria-label="搜索项目或对话"
                />
                {search && (
                  <button
                    type="button"
                    className="icon-button ws-search-clear"
                    aria-label="清空搜索"
                    onClick={() => setSearch("")}
                  >
                    <Icon name="close" size={11} />
                  </button>
                )}
              </div>

              <div className="ws-device-bar">
                {devices.length > 0 ? (
                  <>
                    <div className="ws-device-select-wrap">
                      <span
                        className={`status-dot ${device ? deviceStatusTone(device.state) : "offline"}`}
                      />
                      <select
                        aria-label="切换远程设备"
                        value={deviceId}
                        onChange={(e) => setDeviceId(e.target.value)}
                      >
                        {devices.map((d) => (
                          <option key={d.device_id} value={d.device_id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    {device && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label="设备中继设置"
                        title="配置远程设备中继"
                        onClick={() => {
                          setRelayError(null);
                          setRelayTarget(device);
                        }}
                      >
                        <Icon name="settings" size={14} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="配对新设备"
                      title="配对远程 Mac"
                      onClick={openPairModal}
                    >
                      <Icon name="plus" size={14} />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="button primary full compact"
                    onClick={openPairModal}
                  >
                    + 配对远程 Mac
                  </button>
                )}
              </div>
            </div>

            {/* Workspaces tree */}
            <div className="ws-tree">
              <div className="ws-tree-head">
                <span>WORKSPACES</span>
                {deviceId && (
                  <button
                    type="button"
                    className="icon-button ws-mini-btn"
                    aria-label="新建项目"
                    title="新建项目 (⌘⇧N)"
                    onClick={openCreateProjectModal}
                  >
                    <Icon name="plus" size={13} />
                  </button>
                )}
              </div>

              {!deviceId ? (
                <div className="ws-sidebar-empty">
                  <p>配对远程 Mac 后，可在这里浏览项目并开启多标签对话。</p>
                </div>
              ) : filteredProjects.length === 0 ? (
                <div className="ws-sidebar-empty">
                  <p>
                    {query
                      ? "没有匹配的项目或对话。"
                      : "这台 Mac 上还没有工作区项目。"}
                  </p>
                  {!query && (
                    <button
                      type="button"
                      className="button secondary full compact"
                      onClick={openCreateProjectModal}
                    >
                      + 选择远程目录
                    </button>
                  )}
                </div>
              ) : (
                <div className="ws-project-list">
                  {filteredProjects.map((p) => {
                    const expanded = !!expandedProjects[p.id] || !!query;
                    const projectThreads = (threadsByProject[p.id] ?? []).filter(
                      (t) =>
                        !query ||
                        t.title.toLowerCase().includes(query) ||
                        p.name.toLowerCase().includes(query),
                    );
                    const isSelectedProject = projectId === p.id;
                    return (
                      <div className="ws-project-group" key={p.id}>
                        <div
                          className={`ws-project-row ${isSelectedProject ? "active" : ""}`}
                        >
                          <button
                            type="button"
                            className="ws-project-toggle"
                            aria-expanded={expanded}
                            onClick={() => {
                              setProjectId(p.id);
                              setExpandedProjects((prev) => ({
                                ...prev,
                                [p.id]: !prev[p.id],
                              }));
                            }}
                            title={p.canonical_root}
                          >
                            <span
                              className={`ws-tree-chevron ${expanded ? "open" : ""}`}
                            >
                              <Icon name="chevron" size={11} />
                            </span>
                            <Icon name="folder" size={13} />
                            <span className="ws-project-name">{p.name}</span>
                          </button>
                          <button
                            type="button"
                            className="icon-button ws-project-add"
                            aria-label={`在 ${p.name} 新建对话`}
                            title="新建对话"
                            onClick={() => openCreateThreadModal(p.id)}
                          >
                            <Icon name="plus" size={12} />
                          </button>
                        </div>

                        {expanded && (
                          <div className="ws-thread-tree">
                            {projectThreads.length > 0 ? (
                              projectThreads.map((t) => {
                                const isCurrent =
                                  activeTab?.threadId === t.id &&
                                  activeTab?.deviceId === deviceId;
                                return (
                                  <button
                                    type="button"
                                    key={t.id}
                                    className={`ws-thread-row ${isCurrent ? "active" : ""}`}
                                    onClick={() =>
                                      openTab(
                                        deviceId,
                                        p.id,
                                        t.id,
                                        t.title,
                                        t.status,
                                      )
                                    }
                                    title={t.title}
                                  >
                                    <span
                                      className={`status-dot ${isActiveStatus(t.status) ? "connecting" : isCurrent ? "online" : "offline"}`}
                                    />
                                    <span className="ws-thread-title">
                                      {t.title}
                                    </span>
                                    <span className="ws-thread-provider">
                                      {providerLabel(t.provider_id)}
                                    </span>
                                  </button>
                                );
                              })
                            ) : (
                              <button
                                type="button"
                                className="ws-thread-empty-cta"
                                onClick={() => openCreateThreadModal(p.id)}
                              >
                                <Icon name="plus" size={11} />
                                <span>新建对话</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Sidebar footer */}
            <div className="ws-sidebar-footer">
              {device ? (
                <>
                  <span className="ws-footer-device" title={device.name}>
                    <Icon name="laptop" size={13} />
                    <span>{device.name}</span>
                  </span>
                  <button
                    type="button"
                    className="text-button ws-footer-remove"
                    onClick={() => setRemoveTarget(device)}
                  >
                    移除
                  </button>
                </>
              ) : (
                <span className="subtle">未连接远程设备</span>
              )}
            </div>
          </aside>
        )}

        {/* Right workspace canvas */}
        <main className="ws-canvas">
          {tabs.length > 0 ? (
            <>
              <div className="ws-tab-bar">
                <div className="ws-tab-list" role="tablist" aria-label="对话标签">
                  {tabs.map((tab) => {
                    const isActive = tab.id === activeTabId;
                    return (
                      <div
                        key={tab.id}
                        className={`ws-tab ${isActive ? "active" : ""}`}
                        title={
                          tab.projectName
                            ? `${tab.projectName} · ${tab.label}`
                            : tab.label
                        }
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          className="ws-tab-trigger"
                          onClick={() => setActiveTabId(tab.id)}
                        >
                          {isActiveStatus(tab.status) && (
                            <span className="status-dot connecting" />
                          )}
                          <span className="ws-tab-label">{tab.label}</span>
                        </button>
                        <button
                          type="button"
                          className="ws-tab-close"
                          aria-label={`关闭 ${tab.label}`}
                          onClick={() => closeTab(tab.id)}
                        >
                          <Icon name="close" size={10} />
                        </button>
                      </div>
                    );
                  })}
                </div>
                {deviceId && (
                  <button
                    type="button"
                    className="icon-button ws-tab-add"
                    aria-label="新建对话标签"
                    title="新建对话 (⌘N)"
                    onClick={() => openCreateThreadModal()}
                  >
                    <Icon name="plus" size={13} />
                  </button>
                )}
              </div>

              <div className="ws-tab-panels">
                {tabs.map((tab) => {
                  const tabDevice = devices.find(
                    (d) => d.device_id === tab.deviceId,
                  );
                  const isConnected =
                    !tabDevice || tabDevice.state === "connected";
                  return (
                    <div
                      key={tab.id}
                      role="tabpanel"
                      className="ws-tab-panel"
                      hidden={tab.id !== activeTabId}
                    >
                      <ConsoleChat
                        api={api}
                        deviceId={tab.deviceId}
                        threadId={tab.threadId}
                        deviceConnected={isConnected}
                        onTitle={(title) =>
                          setTabs((prev) =>
                            prev.map((t) =>
                              t.id === tab.id ? { ...t, label: title } : t,
                            ),
                          )
                        }
                        onStatus={(status) =>
                          setTabs((prev) =>
                            prev.map((t) =>
                              t.id === tab.id ? { ...t, status } : t,
                            ),
                          )
                        }
                      />
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="ws-welcome">
              <div className="ws-welcome-inner">
                <div className="ws-welcome-hero">
                  <div className="ws-welcome-icon">
                    <Icon
                      name={
                        !deviceId
                          ? "laptop"
                          : projects.length === 0
                            ? "folder"
                            : "terminal"
                      }
                      size={24}
                    />
                  </div>
                  <h1>
                    {!deviceId
                      ? "连接远程 Mac 开始工作"
                      : projects.length === 0
                        ? `为 ${device?.name ?? "远程 Mac"} 添加项目`
                        : activeProject
                          ? `在「${activeProject.name}」开始对话`
                          : "选择或新建一个对话"}
                  </h1>
                  <p>
                    {!deviceId
                      ? "通过配对码或邀请 JSON 配对远程 Mac，在这里多标签并行操控其上的 Agent。"
                      : projects.length === 0
                        ? "从远程 Mac 的目录中选择项目路径，即可创建工作区并启动 Agent 会话。"
                        : "从左侧工作区选择已有会话，或直接新建对话。支持多标签并行与审批确认。"}
                  </p>
                  <div className="ws-welcome-actions">
                    {!deviceId ? (
                      <button
                        type="button"
                        className="button primary"
                        onClick={openPairModal}
                      >
                        配对远程 Mac
                      </button>
                    ) : projects.length === 0 ? (
                      <button
                        type="button"
                        className="button primary"
                        onClick={openCreateProjectModal}
                      >
                        选择远程目录创建项目
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="button primary"
                          onClick={() => openCreateThreadModal()}
                        >
                          新建对话
                        </button>
                        <button
                          type="button"
                          className="button secondary"
                          onClick={openCreateProjectModal}
                        >
                          新建项目
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Moshi-inspired keyboard shortcuts card */}
                <div className="ws-shortcuts-card" aria-label="快捷键一览">
                  <div className="ws-shortcut-row">
                    <span>快速切换</span>
                    <kbd>⌘K</kbd>
                  </div>
                  <div className="ws-shortcut-row">
                    <span>新建对话</span>
                    <kbd>⌘N</kbd>
                  </div>
                  <div className="ws-shortcut-row">
                    <span>新建项目</span>
                    <kbd>⌘⇧N</kbd>
                  </div>
                  <div className="ws-shortcut-row">
                    <span>关闭当前标签</span>
                    <kbd>⌘W</kbd>
                  </div>
                  <div className="ws-shortcut-row">
                    <span>切换标签页</span>
                    <kbd>⌘1…9</kbd>
                  </div>
                  <div className="ws-shortcut-row">
                    <span>折叠 / 展开侧栏</span>
                    <kbd>⌘B</kbd>
                  </div>
                  <div className="ws-shortcut-row">
                    <span>发送消息</span>
                    <kbd>⌘↵</kbd>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Bottom status bar */}
          <footer className="ws-statusbar">
            <span className="ws-statusbar-path" title={activeProject?.canonical_root}>
              {activeProject
                ? `${device?.name ?? ""} · ${activeProject.canonical_root}`
                : device
                  ? `${device.name} · ${deviceStatusLabel(device)}`
                  : "ArcLink 工作台"}
            </span>
            <div className="ws-statusbar-hints">
              <button
                type="button"
                className="ws-statusbar-btn"
                onClick={openPalette}
              >
                ⌘K 快速切换
              </button>
              {deviceId && (
                <button
                  type="button"
                  className="ws-statusbar-btn"
                  onClick={() => openCreateThreadModal()}
                >
                  ⌘N 新建对话
                </button>
              )}
            </div>
          </footer>
        </main>
      </div>

      {error && (
        <div className="console-error-bar ws-error-bar" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="关闭错误提示"
            onClick={() => setError(null)}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      )}

      {/* Modal: Create Project (with RemoteFolderPicker) */}
      {modal === "project" && deviceId && (
        <div
          className="dialog-overlay ws-modal-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setModal(null);
          }}
        >
          <div
            className={`dialog-box ws-modal ${browsingDir ? "ws-modal-picker" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-label="新建项目"
          >
            {browsingDir ? (
              <RemoteFolderPicker
                api={api}
                deviceId={deviceId}
                deviceName={device?.name ?? "远程 Mac"}
                initialPath={newProjectPath}
                onSelect={handleSelectRemoteDir}
                onCancel={() => setBrowsingDir(false)}
              />
            ) : (
              <form
                className="ws-modal-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleCreateProject();
                }}
              >
                <h2>新建项目</h2>
                <div className="field">
                  <label htmlFor="ws-project-path">远程目录</label>
                  <div className="input-row">
                    <input
                      id="ws-project-path"
                      value={newProjectPath}
                      onChange={(e) => setNewProjectPath(e.target.value)}
                      placeholder="/Users/…/project"
                      required
                      autoFocus
                    />
                    <button
                      type="button"
                      className="button secondary compact"
                      disabled={busy}
                      onClick={() => setBrowsingDir(true)}
                    >
                      选择目录
                    </button>
                  </div>
                  <p className="subtle">
                    点击「选择目录」浏览 {device?.name ?? "远程 Mac"} 的文件夹，或直接输入路径。
                  </p>
                </div>
                <div className="field">
                  <label htmlFor="ws-project-name">项目名称</label>
                  <input
                    id="ws-project-name"
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                    placeholder="选择目录后自动填充"
                    required
                    maxLength={128}
                  />
                </div>
                <div className="dialog-actions">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={busy}
                    onClick={() => setModal(null)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="button primary"
                    disabled={
                      busy || !newProjectPath.trim() || !newProjectName.trim()
                    }
                  >
                    {busy ? "创建中…" : "创建项目"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Modal: New Thread */}
      {modal === "thread" && deviceId && (
        <div
          className="dialog-overlay ws-modal-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setModal(null);
          }}
        >
          <div
            className="dialog-box ws-modal"
            role="dialog"
            aria-modal="true"
            aria-label="新建对话"
          >
            <form
              className="ws-modal-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleCreateThread();
              }}
            >
              <h2>新建对话</h2>
              <div className="field">
                <label htmlFor="ws-thread-project">所属项目</label>
                <select
                  id="ws-thread-project"
                  value={threadModalProjectId}
                  onChange={(e) => setThreadModalProjectId(e.target.value)}
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ws-thread-provider">Agent</label>
                <select
                  id="ws-thread-provider"
                  value={newThreadProvider}
                  onChange={(e) => setNewThreadProvider(e.target.value)}
                >
                  <option value="codex">Codex</option>
                  <option value="claude" disabled={!claudeSupported}>
                    Claude{claudeSupported ? "" : "（需更新远程端）"}
                  </option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="ws-thread-title">对话标题</label>
                <input
                  id="ws-thread-title"
                  value={newThreadTitle}
                  onChange={(e) => setNewThreadTitle(e.target.value)}
                  placeholder="例如：排查构建失败（留空默认「新对话」）"
                  maxLength={128}
                  autoFocus
                />
              </div>
              <div className="dialog-actions">
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={() => setModal(null)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="button primary"
                  disabled={busy || !threadModalProjectId}
                >
                  {busy ? "创建中…" : "开始对话"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Pair Remote Device */}
      {modal === "pair" && (
        <div
          className="dialog-overlay ws-modal-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget && !pairBusy) setModal(null);
          }}
        >
          <div
            className="dialog-box ws-modal"
            role="dialog"
            aria-modal="true"
            aria-label="配对远程设备"
          >
            <div className="ws-modal-form">
              <h2>配对远程 Mac</h2>
              <div
                className="console-pair-tabs"
                role="tablist"
                aria-label="配对方式"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={pairMode === "code"}
                  className={`view-tab ${pairMode === "code" ? "active" : ""}`}
                  onClick={() => {
                    setPairMode("code");
                    setPairText("");
                    setPairError(null);
                  }}
                >
                  配对码
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={pairMode === "json"}
                  className={`view-tab ${pairMode === "json" ? "active" : ""}`}
                  onClick={() => {
                    setPairMode("json");
                    setPairText("");
                    setPairError(null);
                  }}
                >
                  JSON
                </button>
              </div>

              {pairMode === "code" ? (
                <div className="console-pair-field">
                  <label htmlFor="ws-pair-code">输入 6 位配对码</label>
                  <input
                    id="ws-pair-code"
                    className="console-pair-code-input"
                    placeholder="ABC-123"
                    value={pairText}
                    onChange={(e) => setPairText(formatPairCode(e.target.value))}
                    maxLength={7}
                    autoComplete="off"
                    spellCheck={false}
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handlePair();
                    }}
                  />
                  <p className="subtle">
                    在另一台 Mac 的「配对新设备」中生成配对码，2 分钟内有效。
                  </p>
                </div>
              ) : (
                <div className="console-pair-field">
                  <label htmlFor="ws-pair-json">粘贴邀请 JSON</label>
                  <textarea
                    id="ws-pair-json"
                    className="console-pair-textarea"
                    placeholder="粘贴另一台 Mac 复制的邀请 JSON…"
                    value={pairText}
                    onChange={(e) => setPairText(e.target.value)}
                    rows={4}
                    autoFocus
                  />
                </div>
              )}

              {pairError && (
                <div className="console-inline-error" role="alert">
                  <Icon name="alert" size={14} />
                  <span>{pairError}</span>
                </div>
              )}

              <div className="dialog-actions">
                <button
                  type="button"
                  className="button secondary"
                  disabled={pairBusy}
                  onClick={() => setModal(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={pairBusy || !pairReady}
                  onClick={() => void handlePair()}
                >
                  {pairBusy ? "配对中…" : "配对"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Quick Switcher (⌘K) */}
      {modal === "palette" && (
        <div
          className="dialog-overlay ws-modal-overlay ws-palette-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModal(null);
          }}
        >
          <div
            className="dialog-box ws-palette"
            role="dialog"
            aria-modal="true"
            aria-label="快速切换"
          >
            <div className="ws-palette-input-wrap">
              <Icon name="search" size={14} />
              <input
                value={paletteQuery}
                onChange={(e) => {
                  setPaletteQuery(e.target.value);
                  setPaletteIndex(0);
                }}
                placeholder="搜索项目、对话或命令…"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setPaletteIndex((i) =>
                      paletteItems.length
                        ? (i + 1) % paletteItems.length
                        : 0,
                    );
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setPaletteIndex((i) =>
                      paletteItems.length
                        ? (i - 1 + paletteItems.length) % paletteItems.length
                        : 0,
                    );
                  } else if (e.key === "Enter" && paletteItems[paletteIndex]) {
                    e.preventDefault();
                    paletteItems[paletteIndex].run();
                  }
                }}
              />
              <kbd>Esc</kbd>
            </div>
            <div className="ws-palette-list">
              {paletteItems.length ? (
                paletteItems.map((item, idx) => (
                  <button
                    type="button"
                    key={item.id}
                    className={`ws-palette-item ${idx === paletteIndex ? "active" : ""}`}
                    onMouseEnter={() => setPaletteIndex(idx)}
                    onClick={item.run}
                  >
                    <span className="console-row-badge">
                      <Icon
                        name={
                          item.kind === "project"
                            ? "folder"
                            : item.kind === "thread"
                              ? "chat"
                              : "plus"
                        }
                        size={13}
                      />
                    </span>
                    <div className="console-device-info">
                      <span className="name">{item.title}</span>
                      <small>{item.subtitle}</small>
                    </div>
                  </button>
                ))
              ) : (
                <p className="subtle centered ws-palette-empty">
                  没有找到匹配项
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {relayTarget && (
        <DeviceRelayDialog
          device={relayTarget}
          busy={relayBusy}
          error={relayError}
          onSave={handleSaveDeviceRelay}
          onCancel={() => {
            setRelayTarget(null);
            setRelayError(null);
          }}
        />
      )}

      {removeTarget && (
        <ConfirmDialog
          title="移除远程设备"
          confirm="移除"
          busy={busy}
          onCancel={() => setRemoveTarget(null)}
          onConfirm={() => void handleRemoveDevice()}
        >
          <p>
            确定移除 <strong>{removeTarget.name}</strong>？
          </p>
          <p>移除后将断开连接并关闭该设备的打开标签页，需要重新配对才能继续使用。</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
