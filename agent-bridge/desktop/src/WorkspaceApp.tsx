import arclinkIcon from "./assets/arclink-icon.svg";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { Bridge } from "./bridge";
import { controllerBridge, type ControllerBridge } from "./controllerBridge";
import {
  createWorkspaceBridge,
  isLocalDeviceId,
  LOCAL_DEVICE_ID,
  makeLocalWorkspaceDevice,
} from "./workspaceBridge";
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
import {
  WorkspaceRightPanel,
  type RightPanelTabId,
} from "./components/WorkspaceRightPanel";
import { WorkspaceTerminalDrawer } from "./components/WorkspaceTerminalDrawer";
import { localWorkbenchApi } from "./workbenchApi";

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
type ThreadFilter = "all" | "active" | "attention";

const compactWorkspaceQuery = "(max-width: 960px)";

function subscribeToWorkspaceWidth(callback: () => void) {
  const query = window.matchMedia?.(compactWorkspaceQuery);
  query?.addEventListener("change", callback);
  return () => query?.removeEventListener("change", callback);
}

function isCompactWorkspace() {
  return window.matchMedia?.(compactWorkspaceQuery).matches ?? false;
}

const newId = () => crypto.randomUUID();
const providerLabel = (p: string) =>
  p === "claude" ? "Claude" : p === "codex" ? "Codex" : p;
const isActiveStatus = (s: string) =>
  ["queued", "starting", "running", "waiting_approval"].includes(s);
const isAttentionStatus = (s: string) =>
  ["waiting_approval", "outcome_unknown", "failed"].includes(s);

function threadDotTone(status: string, isCurrent: boolean): string {
  if (status === "waiting_approval" || status === "outcome_unknown")
    return "warning";
  if (status === "failed") return "error";
  if (isActiveStatus(status)) return "connecting";
  return isCurrent ? "online" : "offline";
}

function compactRelativeTime(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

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
  if (isLocalDeviceId(device.device_id)) return "本机";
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
  localApi,
  initialDeviceId = "",
  initialProjectId = "",
  initialThreadId = "",
  preview = false,
}: {
  api?: ControllerBridge;
  localApi?: Bridge;
  initialDeviceId?: string;
  initialProjectId?: string;
  initialThreadId?: string;
  preview?: boolean;
}) {
  const workspaceApi = useMemo(
    () => createWorkspaceBridge(api, localApi),
    [api, localApi],
  );
  const [localDeviceName, setLocalDeviceName] = useState<string | null>(null);
  const [devices, setDevices] = useState<ControllerDevice[]>([]);
  const [deviceId, setDeviceId] = useState(
    initialDeviceId || (localApi ? LOCAL_DEVICE_ID : ""),
  );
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
  const tabListRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const restoreTabFocus = useRef(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarSearchOpen, setSidebarSearchOpen] = useState(false);
  const compact = useSyncExternalStore(
    subscribeToWorkspaceWidth,
    isCompactWorkspace,
  );
  const [panelVisibility, setPanelVisibility] = useState<boolean | null>(null);
  const [rightPanelTab, setRightPanelTab] = useState<RightPanelTabId>("changes");
  const projectPanelButtonRef = useRef<HTMLButtonElement>(null);
  const browserPanelButtonRef = useRef<HTMLButtonElement>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const terminalRunSequence = useRef(0);
  const [terminalRunReq, setTerminalRunReq] = useState<{
    seq: number;
    command: string;
    projectId: string;
    label?: string;
  } | null>(null);
  const [pendingMention, setPendingMention] = useState<{
    seq: number;
    path: string;
  } | null>(null);
  const [pendingContext, setPendingContext] = useState<{
    seq: number;
    text: string;
  } | null>(null);
  const [search, setSearch] = useState("");
  const [threadFilter, setThreadFilter] = useState<ThreadFilter>("all");
  const [claudeSupported, setClaudeSupported] = useState(false);
  const [modelsSupported, setModelsSupported] = useState(false);
  const [providerSwitchSupported, setProviderSwitchSupported] = useState(false);
  const [gitBranchByRoot, setGitBranchByRoot] = useState<
    Record<string, string | null>
  >({});
  const [gitBranchesByRoot, setGitBranchesByRoot] = useState<
    Record<string, string[]>
  >({});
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

  const allDevices = useMemo(() => {
    if (!localApi) return devices;
    return [makeLocalWorkspaceDevice(localDeviceName), ...devices];
  }, [devices, localApi, localDeviceName]);

  const device = allDevices.find((d) => d.device_id === deviceId);
  const rightPanelOpen = Boolean(device) && (panelVisibility ?? !compact);
  const browserPanelOpen = rightPanelOpen && rightPanelTab === "browser";
  const projectPanelOpen = rightPanelOpen && rightPanelTab !== "browser";
  const closeCompactPanel = useCallback(() => {
    setPanelVisibility(false);
    const trigger = browserPanelOpen ? browserPanelButtonRef : projectPanelButtonRef;
    trigger.current?.focus();
  }, [browserPanelOpen]);
  const isLocal = isLocalDeviceId(deviceId);
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const activeProject =
    projects.find((p) => p.id === (activeTab?.projectId ?? projectId)) ?? null;
  const headerProjectName = activeProject?.name || activeTab?.projectName;
  const activeGitBranch = activeProject
    ? (gitBranchByRoot[`${deviceId}:${activeProject.canonical_root}`] ?? null)
    : null;
  const activeGitBranches = activeProject
    ? (gitBranchesByRoot[`${deviceId}:${activeProject.canonical_root}`] ?? [])
    : [];
  const availableThreads = useMemo(() => {
    const out: Array<{ thread: ManagedThread; projectName: string }> = [];
    for (const p of projects) {
      for (const t of threadsByProject[p.id] ?? []) {
        out.push({ thread: t, projectName: p.name });
      }
    }
    return out;
  }, [projects, threadsByProject]);
  const hasMultiDeviceTabs = useMemo(
    () => new Set(tabs.map((t) => t.deviceId)).size > 1,
    [tabs],
  );
  const pairReady = pairText.replace(/[^A-Z0-9]/g, "").length === 6;

  useEffect(() => {
    const list = tabListRef.current;
    const tab = list?.querySelector(".ws-tab.active");
    if (restoreTabFocus.current) {
      restoreTabFocus.current = false;
      (
        tab?.querySelector<HTMLButtonElement>('[role="tab"]') ?? headerRef.current
      )?.focus();
    }
    if (!list || !tab) return;
    const revealTab = () => {
      const listBounds = list.getBoundingClientRect();
      const tabBounds = tab.getBoundingClientRect();
      if (tabBounds.left < listBounds.left) {
        list.scrollLeft += tabBounds.left - listBounds.left;
      } else if (tabBounds.right > listBounds.right) {
        list.scrollLeft += tabBounds.right - listBounds.right;
      }
    };
    revealTab();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(revealTab);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeTabId, tabs.length]);

  const handleTabListKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    );
    const current = buttons.findIndex((button) => button === event.target);
    if (current < 0) return;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = (current + 1) % tabs.length;
        break;
      case "ArrowLeft":
        next = (current + tabs.length - 1) % tabs.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    setActiveTabId(tabs[next].id);
    buttons[next].focus();
  };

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
      restoreTabFocus.current =
        tabListRef.current?.contains(document.activeElement) ?? false;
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
        const list = await workspaceApi.listThreads(targetDeviceId, targetProjectId);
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
    [workspaceApi, openTab],
  );

  // --- load local device name when localApi is enabled ---
  useEffect(() => {
    if (!localApi) return;
    let cancelled = false;
    void localApi
      .snapshot()
      .then((snap) => {
        if (!cancelled) {
          setLocalDeviceName(snap.settings.device_name || null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [localApi]);

  // --- subscribe to focus handoff from menubar popover ---
  useEffect(() => {
    let unsub: (() => void) | undefined;
    void workspaceApi
      .subscribeWorkspaceFocus((payload: WorkspaceFocusPayload) => {
        const nextDevice = payload.device_id ?? "";
        const nextProject = payload.project_id ?? "";
        const nextThread = payload.thread_id ?? "";
        pendingFocus.current =
          nextDevice || nextProject || nextThread
            ? {
                deviceId: nextDevice || undefined,
                projectId: nextProject || undefined,
                threadId: nextThread || undefined,
              }
            : null;
        if (nextDevice && (!isLocalDeviceId(nextDevice) || localApi)) {
          setDeviceId(nextDevice);
        }
        if (nextProject) {
          setProjectId(nextProject);
          setExpandedProjects((prev) => ({ ...prev, [nextProject]: true }));
          if (nextDevice) {
            void workspaceApi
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
  }, [workspaceApi, localApi, loadThreadsForProject]);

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
          if (preferred) {
            if (isLocalDeviceId(preferred) && localApi) return preferred;
            if (list.some((d) => d.device_id === preferred)) return preferred;
          }
          if (prev) {
            if (isLocalDeviceId(prev) && localApi) return prev;
            if (list.some((d) => d.device_id === prev)) return prev;
          }
          if (localApi) return LOCAL_DEVICE_ID;
          return list[0]?.device_id ?? "";
        });
      } catch (e) {
        if (!cancelled && !localApi) setError(normalizeErrorMessage(e));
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
  }, [api, localApi]);

  // --- load projects when device changes ---
  useEffect(() => {
    let cancelled = false;
    setProjects([]);
    setThreadsByProject({});
    setClaudeSupported(false);
    setModelsSupported(false);
    setProviderSwitchSupported(false);
    if (!deviceId) {
      setProjectId("");
      return;
    }
    const load = async () => {
      try {
        const list = await workspaceApi.listProjects(deviceId);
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
              list.some((p) => e[p.id]) ? e : { ...e, [first]: true },
            );
          }
          return first;
        });
      } catch (e) {
        if (!cancelled) setError(normalizeErrorMessage(e));
      }
    };
    void load();
    void workspaceApi
      .describeEnvironment(deviceId)
      .then((env) => {
        if (!cancelled) {
          setClaudeSupported(env.capabilities.includes("managed_claude_v1"));
          setModelsSupported(env.capabilities.includes("managed_models_v1"));
          setProviderSwitchSupported(
            env.capabilities.includes("managed_provider_switch_v1"),
          );
        }
      })
      .catch(() => {});
    const timer = setInterval(() => void load(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [workspaceApi, deviceId]);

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

  // --- detect git branch for active project (T3 Code repo context) ---
  const activeProjectRoot = activeProject?.canonical_root ?? "";
  useEffect(() => {
    if (!deviceId || !activeProjectRoot) return;
    let cancelled = false;
    const cacheKey = `${deviceId}:${activeProjectRoot}`;
    void workspaceApi
      .listGitBranches(deviceId, activeProjectRoot)
      .then((info) => {
        if (cancelled) return;
        setGitBranchByRoot((prev) => ({
          ...prev,
          [cacheKey]: info.is_git_repo ? (info.current_branch ?? null) : null,
        }));
        setGitBranchesByRoot((prev) => ({
          ...prev,
          [cacheKey]: info.is_git_repo ? info.branches : [],
        }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeProjectRoot, deviceId, workspaceApi]);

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
      if (
        event.ctrlKey && !event.metaKey &&
        event.target instanceof Element && event.target.closest(".ws-terminal-surface")
      ) return;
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
      if (meta && event.key.toLowerCase() === "j") {
        event.preventDefault();
        if (!terminalOpen && compact && rightPanelOpen) closeCompactPanel();
        setTerminalOpen((v) => !v);
        return;
      }
      if (meta && event.key.toLowerCase() === "i") {
        if (!deviceId) return;
        event.preventDefault();
        if (compact && rightPanelOpen) {
          closeCompactPanel();
          return;
        }
        setPanelVisibility(!rightPanelOpen);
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
      if (
        event.key === "Escape" &&
        modal &&
        !browsingDir &&
        !removeTarget &&
        !relayTarget
      ) {
        event.preventDefault();
        setModal(null);
      } else if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        compact &&
        rightPanelOpen &&
        !modal &&
        !removeTarget &&
        !relayTarget
      ) {
        event.preventDefault();
        closeCompactPanel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeTabId,
    browsingDir,
    closeCompactPanel,
    closeTab,
    compact,
    deviceId,
    modal,
    openCreateProjectModal,
    openCreateThreadModal,
    openPalette,
    relayTarget,
    removeTarget,
    rightPanelOpen,
    tabs,
    terminalOpen,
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
      const created = await workspaceApi.createProject(
        deviceId,
        newId(),
        newProjectPath.trim(),
        newProjectName.trim(),
      );
      const list = await workspaceApi.listProjects(deviceId);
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
      const created = await workspaceApi.createThread(
        deviceId,
        newId(),
        pid,
        newThreadProvider,
        newThreadTitle.trim() || "新对话",
      );
      const list = await workspaceApi.listThreads(deviceId, pid);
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
      const paired = await api.pairByCode(pairText.trim());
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
        setDeviceId(localApi ? LOCAL_DEVICE_ID : (list[0]?.device_id ?? ""));
      }
    });
  };

  // --- filtered tree & inbox counters ---
  const query = search.trim().toLowerCase();
  const threadCounts = useMemo(() => {
    let activeCount = 0;
    let attentionCount = 0;
    for (const list of Object.values(threadsByProject)) {
      for (const t of list) {
        if (isActiveStatus(t.status)) activeCount += 1;
        if (isAttentionStatus(t.status)) attentionCount += 1;
      }
    }
    return { activeCount, attentionCount };
  }, [threadsByProject]);

  const matchesThreadFilter = useCallback(
    (t: ManagedThread) => {
      if (threadFilter === "active") return isActiveStatus(t.status);
      if (threadFilter === "attention") return isAttentionStatus(t.status);
      return true;
    },
    [threadFilter],
  );

  const filteredProjects = useMemo(() => {
    return projects.filter((p) => {
      const list = threadsByProject[p.id] ?? [];
      if (threadFilter !== "all") {
        const hasMatch = list.some(
          (t) =>
            matchesThreadFilter(t) &&
            (!query ||
              t.title.toLowerCase().includes(query) ||
              p.name.toLowerCase().includes(query)),
        );
        return hasMatch;
      }
      if (!query) return true;
      if (
        p.name.toLowerCase().includes(query) ||
        p.canonical_root.toLowerCase().includes(query)
      ) {
        return true;
      }
      return list.some((t) => t.title.toLowerCase().includes(query));
    });
  }, [matchesThreadFilter, projects, query, threadFilter, threadsByProject]);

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
        title: isLocal ? "新建项目（选择本地目录）" : "新建项目（选择远程目录）",
        subtitle: device ? `在 ${device.name} 上添加目录` : "添加目录",
        run: () => openCreateProjectModal(),
      });
    }
    for (const d of allDevices) {
      if (d.device_id === deviceId) continue;
      items.push({
        id: `dev-${d.device_id}`,
        kind: "action",
        title: `切换到 ${d.name}`,
        subtitle: isLocalDeviceId(d.device_id)
          ? "本机工作区"
          : `远程 Mac · ${deviceStatusLabel(d)}`,
        run: () => {
          setDeviceId(d.device_id);
          setModal(null);
        },
      });
    }
    items.push({
      id: "act-pair",
      kind: "action",
      title: "配对远程 Mac",
      subtitle: "通过 6 位配对码添加远程 Mac",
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
    allDevices,
    device,
    deviceId,
    isLocal,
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

      {/* Full-height T3 Code / Codex layout: Sidebar (full height) + Main Column */}
      <div className="ws-body">
        {sidebarOpen && (
          <aside className="ws-sidebar" aria-label="工作区侧栏">
            {/* Traffic-light safe top chrome inside sidebar */}
            <div className="ws-sidebar-chrome" data-tauri-drag-region>
              <div className="ws-sidebar-chrome-actions ws-drag-exempt">
                <button
                  type="button"
                  className="ws-icon-btn sm"
                  aria-label="快速切换"
                  title="快速切换 (⌘K)"
                  onClick={openPalette}
                >
                  <Icon name="search" size={13} />
                </button>
                <button
                  type="button"
                  className="ws-icon-btn sm"
                  aria-label="新建工作台窗口"
                  title="新建独立窗口"
                  onClick={() =>
                    void localWorkbenchApi.openNewWorkspaceWindow(
                      deviceId || null,
                      activeProject?.id ?? null,
                      null,
                    )
                  }
                >
                  <Icon name="external" size={13} />
                </button>
                <button
                  type="button"
                  className="ws-icon-btn sm"
                  aria-label="折叠侧栏"
                  title="折叠侧栏 (⌘B)"
                  onClick={() => setSidebarOpen(false)}
                >
                  <Icon name="sidebar" size={14} />
                </button>
              </div>
            </div>

            <div className="ws-sidebar-top">
              <div className="ws-device-bar">
                {allDevices.length > 0 ? (
                  <>
                    <div className="ws-device-select-wrap">
                      <span
                        className={`status-dot ${device ? deviceStatusTone(device.state) : "offline"}`}
                      />
                      <select
                        aria-label="切换工作区设备"
                        value={deviceId}
                        onChange={(e) => setDeviceId(e.target.value)}
                      >
                        {localApi && devices.length > 0 ? (
                          <>
                            <optgroup label="本机">
                              {allDevices
                                .filter((d) => isLocalDeviceId(d.device_id))
                                .map((d) => (
                                  <option key={d.device_id} value={d.device_id}>
                                    {d.name}
                                  </option>
                                ))}
                            </optgroup>
                            <optgroup label="远程设备">
                              {devices.map((d) => (
                                <option key={d.device_id} value={d.device_id}>
                                  {d.name}
                                </option>
                              ))}
                            </optgroup>
                          </>
                        ) : (
                          allDevices.map((d) => (
                            <option key={d.device_id} value={d.device_id}>
                              {d.name}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                    {device && !isLocal && (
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

              {deviceId && (
                <div className="ws-sidebar-quickrow">
                  <button
                    type="button"
                    className="ws-new-thread-btn"
                    onClick={() => openCreateThreadModal()}
                  >
                    <Icon name="edit" size={13} />
                    <span>新建对话</span>
                    <kbd>⌘N</kbd>
                  </button>
                  <button
                    type="button"
                    className={`ws-icon-btn sm${sidebarSearchOpen || search || threadFilter !== "all" ? " active" : ""}`}
                    aria-label="筛选对话"
                    title="搜索与筛选对话"
                    onClick={() => setSidebarSearchOpen((v) => !v)}
                  >
                    <Icon name="search" size={13} />
                  </button>
                </div>
              )}

              {(sidebarSearchOpen || search || threadFilter !== "all") && (
                <>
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

                  {deviceId && projects.length > 0 && (
                    <div
                      className="ws-filter-pills"
                      role="group"
                      aria-label="对话状态筛选"
                    >
                      <button
                        type="button"
                        className={`ws-filter-pill ${threadFilter === "all" ? "active" : ""}`}
                        onClick={() => setThreadFilter("all")}
                      >
                        全部
                      </button>
                      <button
                        type="button"
                        className={`ws-filter-pill ${threadFilter === "active" ? "active" : ""}`}
                        onClick={() => setThreadFilter("active")}
                      >
                        进行中
                        {threadCounts.activeCount > 0 && (
                          <span className="ws-filter-count">
                            {threadCounts.activeCount}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        className={`ws-filter-pill ${threadFilter === "attention" ? "active" : ""}`}
                        onClick={() => setThreadFilter("attention")}
                      >
                        待处理
                        {threadCounts.attentionCount > 0 && (
                          <span className="ws-filter-count attention">
                            {threadCounts.attentionCount}
                          </span>
                        )}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Workspaces tree */}
            <div className="ws-tree">
              <div className="ws-tree-head">
                <span>PROJECTS</span>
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
                    {query || threadFilter !== "all"
                      ? "当前筛选下没有匹配的对话。"
                      : isLocal
                        ? "本机还没有工作区项目。"
                        : "这台 Mac 上还没有工作区项目。"}
                  </p>
                  {threadFilter !== "all" ? (
                    <button
                      type="button"
                      className="button secondary full compact"
                      onClick={() => setThreadFilter("all")}
                    >
                      查看全部对话
                    </button>
                  ) : !query && (
                    <button
                      type="button"
                      className="button secondary full compact"
                      onClick={openCreateProjectModal}
                    >
                      {isLocal ? "+ 选择本地目录" : "+ 选择远程目录"}
                    </button>
                  )}
                </div>
              ) : (
                <div className="ws-project-list">
                  {filteredProjects.map((p) => {
                    const expanded =
                      !!expandedProjects[p.id] ||
                      !!query ||
                      threadFilter !== "all";
                    const projectThreads = (threadsByProject[p.id] ?? []).filter(
                      (t) =>
                        matchesThreadFilter(t) &&
                        (!query ||
                          t.title.toLowerCase().includes(query) ||
                          p.name.toLowerCase().includes(query)),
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
                                const relTime = compactRelativeTime(t.updated_at);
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
                                      className={`status-dot ${threadDotTone(t.status, isCurrent)}${isActiveStatus(t.status) ? " ws-dot-pulse" : ""}`}
                                    />
                                    <span className="ws-thread-title">
                                      {t.title}
                                    </span>
                                    {t.status === "waiting_approval" ? (
                                      <span className="ws-thread-badge warning">
                                        待批准
                                      </span>
                                    ) : (
                                      <span className="ws-thread-meta">
                                        <span className="ws-thread-provider">
                                          {providerLabel(t.provider_id)}
                                        </span>
                                        {relTime && (
                                          <span className="ws-thread-time">
                                            {relTime}
                                          </span>
                                        )}
                                      </span>
                                    )}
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
                isLocal ? (
                  <>
                    <span className="ws-footer-device" title={device.name}>
                      <Icon name="laptop" size={13} />
                      <span>本机服务</span>
                    </span>
                    <button
                      type="button"
                      className="text-button"
                      onClick={openPairModal}
                    >
                      + 配对远程
                    </button>
                  </>
                ) : (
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
                )
              ) : (
                <span className="subtle">未连接远程设备</span>
              )}
            </div>
          </aside>
        )}

        {/* Right Main Column: Minimal Single-Row Header + Canvas/RightPanel */}
        <div className="ws-main-column">
          <header
            ref={headerRef}
            tabIndex={-1}
            className={`ws-canvas-header${!sidebarOpen ? " sidebar-collapsed" : ""}`}
            data-tauri-drag-region
          >
            <div className="ws-canvas-header-left">
              {!sidebarOpen && (
                <button
                  type="button"
                  className="ws-icon-btn sm ws-drag-exempt"
                  aria-label="展开侧栏"
                  title="展开侧栏 (⌘B)"
                  onClick={() => setSidebarOpen(true)}
                >
                  <Icon name="sidebar" size={15} />
                </button>
              )}
              {headerProjectName || (activeTab && tabs.length === 1) ? (
                <div className="ws-canvas-crumb">
                  {headerProjectName && (
                    <>
                      <span className="ws-project-monogram" aria-hidden="true">
                        {headerProjectName.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="ws-canvas-project" title={headerProjectName}>
                        {headerProjectName}
                      </span>
                    </>
                  )}
                  {activeTab && tabs.length === 1 && (
                    <>
                      {headerProjectName && (
                        <span className="ws-breadcrumb-sep" aria-hidden="true">/</span>
                      )}
                      <span className="ws-canvas-thread" title={activeTab.label}>
                        {activeTab.label}
                      </span>
                    </>
                  )}
                </div>
              ) : (
                <div className="ws-canvas-crumb">
                  <img src={arclinkIcon} width={16} height={16} alt="" />
                  <span className="ws-canvas-thread">ArcLink</span>
                </div>
              )}
            </div>

            <div
              className="ws-layout-toggles ws-drag-exempt"
              role="group"
              aria-label="面板布局"
            >
              <button
                ref={browserPanelButtonRef}
                type="button"
                className={`ws-layout-btn${browserPanelOpen ? " active" : ""}`}
                aria-label="嵌入式浏览器预览"
                aria-expanded={browserPanelOpen}
                disabled={!device}
                title="内置浏览器预览"
                onClick={() => {
                  if (browserPanelOpen) {
                    if (compact) closeCompactPanel();
                    else setPanelVisibility(false);
                  } else {
                    setPanelVisibility(true);
                    setRightPanelTab("browser");
                  }
                }}
              >
                <Icon name="eye" size={14} />
              </button>
              <button
                type="button"
                className={`ws-layout-btn${terminalOpen ? " active" : ""}`}
                aria-label={terminalOpen ? "隐藏终端" : "打开终端"}
                aria-expanded={terminalOpen}
                title="底部终端 (⌘J)"
                onClick={() => {
                  if (!terminalOpen && compact && rightPanelOpen) {
                    setPanelVisibility(false);
                  }
                  setTerminalOpen((v) => !v);
                }}
              >
                <Icon name="terminal" size={14} />
              </button>
              <button
                ref={projectPanelButtonRef}
                type="button"
                className={`ws-layout-btn${projectPanelOpen ? " active" : ""}`}
                aria-label={projectPanelOpen ? "隐藏右侧面板" : "显示右侧面板"}
                aria-expanded={projectPanelOpen}
                disabled={!device}
                title="右侧项目与 Git 面板 (⌘I)"
                onClick={() => {
                  if (projectPanelOpen) {
                    if (compact) closeCompactPanel();
                    else setPanelVisibility(false);
                  } else {
                    setPanelVisibility(true);
                    if (rightPanelTab === "browser") setRightPanelTab("changes");
                  }
                }}
              >
                <Icon name="sidebar" size={14} />
              </button>
            </div>
          </header>

          <div className={`ws-canvas-split${compact ? " compact" : ""}`}>
            {/* Main Chat Canvas */}
            <main className="ws-canvas" inert={compact && rightPanelOpen}>
              {tabs.length > 0 ? (
                <>
                  {tabs.length > 1 && (
                    <div className="ws-tab-bar">
                      <div
                        ref={tabListRef}
                        className="ws-tab-list"
                        role="tablist"
                        aria-label="对话标签"
                        onKeyDown={handleTabListKey}
                      >
                        {tabs.map((tab) => {
                          const isActive = tab.id === activeTabId;
                          const tabDevice = allDevices.find(
                            (d) => d.device_id === tab.deviceId,
                          );
                          const tabDeviceTag = isLocalDeviceId(tab.deviceId)
                            ? "本机"
                            : (tabDevice?.name ?? "");
                          return (
                            <div
                              key={tab.id}
                              className={`ws-tab ${isActive ? "active" : ""}`}
                              title={
                                [tabDeviceTag, tab.projectName, tab.label]
                                  .filter(Boolean)
                                  .join(" · ")
                              }
                            >
                              <button
                                type="button"
                                role="tab"
                                aria-selected={isActive}
                                aria-controls={`workspace-conversation-${tab.id}`}
                                id={`workspace-tab-${tab.id}`}
                                tabIndex={isActive ? 0 : -1}
                                className="ws-tab-trigger"
                                onClick={() => setActiveTabId(tab.id)}
                              >
                                {isActiveStatus(tab.status) && (
                                  <span className="status-dot connecting" />
                                )}
                                {hasMultiDeviceTabs && tabDeviceTag && (
                                  <span
                                    className={`ws-tab-scope ${isLocalDeviceId(tab.deviceId) ? "local" : ""}`}
                                  >
                                    {tabDeviceTag}
                                  </span>
                                )}
                                <span className="ws-tab-label">{tab.label}</span>
                              </button>
                              <button
                                type="button"
                                className="ws-tab-close"
                                tabIndex={isActive ? 0 : -1}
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
                  )}

                  <div className="ws-tab-panels">
                    {tabs.map((tab) => {
                      const tabDevice = allDevices.find(
                        (d) => d.device_id === tab.deviceId,
                      );
                      const tabIsLocal = isLocalDeviceId(tab.deviceId);
                      const isConnected =
                        tabIsLocal || !tabDevice || tabDevice.state === "connected";
                      return (
                        <div
                          key={tab.id}
                          role="tabpanel"
                          id={`workspace-conversation-${tab.id}`}
                          aria-labelledby={
                            tabs.length > 1 ? `workspace-tab-${tab.id}` : undefined
                          }
                          aria-label={tabs.length === 1 ? tab.label : undefined}
                          className="ws-tab-panel"
                          hidden={tab.id !== activeTabId}
                        >
                          <ConsoleChat
                            api={workspaceApi}
                            deviceId={tab.deviceId}
                            threadId={tab.threadId}
                            deviceConnected={isConnected}
                            active={tab.id === activeTabId}
                            deviceName={tabDevice?.name}
                            isLocal={tabIsLocal}
                            claudeSupported={
                              tab.deviceId === deviceId ? claudeSupported : undefined
                            }
                            modelsSupported={
                              tab.deviceId === deviceId ? modelsSupported : undefined
                            }
                            providerSwitchSupported={
                              tab.deviceId === deviceId
                                ? providerSwitchSupported
                                : undefined
                            }
                            gitBranch={
                              tab.deviceId === deviceId &&
                              tab.projectId === activeProject?.id
                                ? activeGitBranch
                                : null
                            }
                            hideHeaderChrome
                            pendingMention={
                              tab.id === activeTabId ? pendingMention : null
                            }
                            pendingContext={
                              tab.id === activeTabId ? pendingContext : null
                            }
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
                        ? isLocal
                          ? "为本机添加工作区项目"
                          : `为 ${device?.name ?? "远程 Mac"} 添加项目`
                        : activeProject
                          ? `在「${activeProject.name}」开始对话`
                          : "选择或新建一个对话"}
                  </h1>
                  <p>
                    {!deviceId
                      ? "通过 6 位配对码配对远程 Mac，在这里多标签并行操控其上的 Agent。"
                      : projects.length === 0
                        ? isLocal
                          ? "选择本机 Mac 的项目文件夹，即可在这里与本机 Agent 协作，并与手机同步记录。"
                          : "从远程 Mac 的目录中选择项目路径，即可创建工作区并启动 Agent 会话。"
                        : "从左侧工作区选择已有会话，或直接新建对话。支持本机与远程多标签并行与审批确认。"}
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
                        {isLocal ? "选择本地目录创建项目" : "选择远程目录创建项目"}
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

                <div className="ws-shortcuts-card" aria-label="快捷键一览">
                  <div className="ws-shortcut-row">
                    <span>切换终端</span>
                    <kbd>⌘J</kbd>
                  </div>
                  <div className="ws-shortcut-row">
                    <span>右侧面板</span>
                    <kbd>⌘I</kbd>
                  </div>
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
                    <kbd>↵ / ⌘↵</kbd>
                  </div>
                </div>
              </div>
            </div>
          )}
          {terminalOpen && (
            <WorkspaceTerminalDrawer
              cwd={activeProject?.canonical_root ?? null}
              projectId={activeProject?.id ?? null}
              isLocal={isLocal}
              runRequest={terminalRunReq}
              onRunRequestConsumed={(seq) =>
                setTerminalRunReq((current) => current?.seq === seq ? null : current)
              }
              onSendOutputToChat={(text) =>
                setPendingContext((prev) => ({
                  seq: (prev?.seq ?? 0) + 1,
                  text,
                }))
              }
              onClose={() => setTerminalOpen(false)}
            />
          )}
        </main>
        {compact && rightPanelOpen && (
          <button
            type="button"
            className="ws-right-panel-scrim"
            tabIndex={-1}
            aria-label="关闭工作区工具面板"
            onClick={closeCompactPanel}
          />
        )}
        {device && (
          <WorkspaceRightPanel
            visible={rightPanelOpen}
            browserVisible={rightPanelOpen && !modal && !removeTarget && !relayTarget}
            deviceId={deviceId}
            deviceName={device.name}
            deviceConnected={isLocal || device.state === "connected"}
            isLocal={isLocal}
            projectPath={activeProject?.canonical_root ?? null}
            branches={activeGitBranches}
            currentBranch={activeGitBranch}
            activeTab={rightPanelTab}
            onActiveTabChange={(tab) => {
              setPanelVisibility(true);
              setRightPanelTab(tab);
            }}
            onCloseOverlay={compact ? closeCompactPanel : undefined}
            workspaceApi={workspaceApi}
            availableThreads={availableThreads}
            activeThreadId={activeTab?.threadId ?? null}
            claudeSupported={claudeSupported}
            modelsSupported={modelsSupported}
            providerSwitchSupported={providerSwitchSupported}
            onBranchChanged={(branch) => {
              if (!activeProject) return;
              const cacheKey = `${deviceId}:${activeProject.canonical_root}`;
              setGitBranchByRoot((prev) => ({ ...prev, [cacheKey]: branch }));
            }}
            onWorktreeCreated={(wtPath, branch) => {
              void runAction(async () => {
                const name = branch
                  ? `${activeProject?.name ?? "worktree"} (${branch.split("/").pop()})`
                  : wtPath.split("/").filter(Boolean).pop() ?? "worktree";
                const created = await workspaceApi.createProject(
                  deviceId,
                  crypto.randomUUID(),
                  wtPath,
                  name,
                );
                const list = await workspaceApi.listProjects(deviceId);
                setProjects(list);
                setProjectId(created.id);
                setExpandedProjects((e) => ({ ...e, [created.id]: true }));
              });
            }}
            onRunScript={(command, label) => {
              if (!activeProject || !isLocal) return;
              if (compact) closeCompactPanel();
              setTerminalOpen(true);
              setTerminalRunReq({
                seq: ++terminalRunSequence.current,
                projectId: activeProject.id,
                command,
                label,
              });
            }}
            onInsertMention={(filePath) => {
              if (compact) closeCompactPanel();
              setPendingMention((prev) => ({
                seq: (prev?.seq ?? 0) + 1,
                path: filePath,
              }));
            }}
            onSendContextToChat={(text) => {
              if (compact) closeCompactPanel();
              setPendingContext((prev) => ({
                seq: (prev?.seq ?? 0) + 1,
                text,
              }));
            }}
          />
        )}
          </div>
        </div>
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
                api={workspaceApi}
                deviceId={deviceId}
                deviceName={device?.name ?? (isLocal ? "本机" : "远程 Mac")}
                isLocal={isLocal}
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
                  <label htmlFor="ws-project-path">
                    {isLocal ? "本地目录" : "远程目录"}
                  </label>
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
                    点击「选择目录」浏览 {device?.name ?? (isLocal ? "本机" : "远程 Mac")} 的文件夹，或直接输入路径。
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
                    Claude{claudeSupported ? "" : isLocal ? "（当前环境暂不支持）" : "（需更新远程端）"}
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
                  在另一台 Mac 点击「+ 配对」→「生成配对码」，2 分钟内有效。
                </p>
              </div>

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
