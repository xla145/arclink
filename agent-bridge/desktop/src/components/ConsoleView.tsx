import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { controllerBridge, type ControllerBridge } from "../controllerBridge";
import { LOCAL_DEVICE_ID } from "../workspaceBridge";
import type {
  ControllerDevice,
  ControllerDeviceEvent,
  DeviceRelayUpdate,
} from "../controllerTypes";
import type {
  BridgeError,
  ManagedProject,
  ManagedThread,
} from "../types";
import { Icon } from "./Icons";
import { ConfirmDialog, EmptyState } from "./Common";
import { ConsoleChat } from "./ConsoleChat";
import { DeviceRelayDialog } from "./DeviceRelayDialog";
import { RemoteFolderPicker } from "./RemoteFolderPicker";

type ConsoleStage = "devices" | "projects" | "threads" | "chat";

const newId = () => crypto.randomUUID();
const providerLabel = (p: string) =>
  p === "claude" ? "Claude" : p === "codex" ? "Codex" : p;
const active = (s: string) =>
  ["queued", "starting", "running", "waiting_approval"].includes(s);
const statusText = (s: string) =>
  ({
    active: "进行中",
    idle: "就绪",
    queued: "等待执行",
    starting: "正在启动",
    running: "正在执行",
    waiting_approval: "等待批准",
    outcome_unknown: "结果待确认",
    completed: "已完成",
    interrupted: "已停止",
    failed: "执行失败",
  })[s] ?? s;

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
      ? "在线 · 直连"
      : device.path_kind === "relay"
        ? "在线 · 中继"
        : "在线";
  }
  if (device.state === "connecting") return "连接中";
  if (device.state === "failed") return "连接失败";
  return "离线";
}

function normalizeError(error: unknown): BridgeError {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return {
      code:
        "code" in error && typeof error.code === "string"
          ? error.code
          : "unknown",
      message: error.message,
    };
  }
  return {
    code: "unknown",
    message: typeof error === "string" ? error : "操作失败，请重试。",
  };
}

export function ConsoleView({
  api = controllerBridge,
  initialPairing = false,
}: {
  api?: ControllerBridge;
  initialPairing?: boolean;
}) {
  // --- state ---
  const [stage, setStage] = useState<ConsoleStage>("devices");
  const [devices, setDevices] = useState<ControllerDevice[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [projects, setProjects] = useState<ManagedProject[]>([]);
  const [projectId, setProjectId] = useState("");
  const [threads, setThreads] = useState<ManagedThread[]>([]);
  const [threadId, setThreadId] = useState("");
  // Multi-tab: each open tab is a { id, threadId, label, status }
  const [tabs, setTabs] = useState<Array<{ id: string; deviceId: string; threadId: string; label: string; status: string }>>([]);
  const [activeTabId, setActiveTabId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [threadListError, setThreadListError] = useState<string | null>(null);
  const [pairing, setPairing] = useState(initialPairing);
  const [pairMode, setPairMode] = useState<"code" | "json">("code");
  const [pairText, setPairText] = useState("");
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ControllerDevice | null>(
    null,
  );
  const [relayTarget, setRelayTarget] = useState<ControllerDevice | null>(null);
  const [relayBusy, setRelayBusy] = useState(false);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [creatingProject, setCreatingProject] = useState(false);
  const [browsingDir, setBrowsingDir] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectPath, setNewProjectPath] = useState("");
  const [creatingThread, setCreatingThread] = useState(false);
  const [newThreadTitle, setNewThreadTitle] = useState("");
  const [newThreadProvider, setNewThreadProvider] = useState("codex");
  const [claudeSupported, setClaudeSupported] = useState(false);

  const autoProjectName = useRef("");
  const selection = useRef({ deviceId, projectId });
  selection.current = { deviceId, projectId };

  const device = devices.find((d) => d.device_id === deviceId);
  const deviceConnected = device?.state === "connected";
  const project = projects.find((p) => p.id === projectId);
  const pairReady =
    pairMode === "code"
      ? pairText.replace(/[^A-Z0-9]/g, "").length === 6
      : pairText.trim().length > 0;

  const openInMainWindow = useCallback(
    async (
      targetDeviceId?: string,
      targetProjectId?: string,
      targetThreadId?: string,
    ): Promise<boolean> => {
      if (!api.openWorkspace) return false;
      try {
        await api.openWorkspace(
          targetDeviceId ?? (deviceId || null),
          targetProjectId ?? (projectId || null),
          targetThreadId ?? null,
        );
        return true;
      } catch {
        return false;
      }
    },
    [api, deviceId, projectId],
  );

  const openTab = useCallback(
    (tid: string, label?: string) => {
      const openInline = () => {
        const existing = tabs.find(
          (t) => t.deviceId === deviceId && t.threadId === tid,
        );
        if (existing) {
          setActiveTabId(existing.id);
          setThreadId(tid);
          setStage("chat");
          return;
        }
        if (tabs.filter((tab) => tab.deviceId === deviceId).length >= 4) {
          setError("每台设备最多打开 4 个对话标签。请先关闭一个标签。");
          return;
        }
        const tabId = crypto.randomUUID();
        const thread = threads.find((t) => t.id === tid);
        setTabs((prev) => [
          ...prev,
          {
            id: tabId,
            deviceId,
            threadId: tid,
            label: label ?? thread?.title ?? "对话",
            status: thread?.status ?? "idle",
          },
        ]);
        setActiveTabId(tabId);
        setThreadId(tid);
        setStage("chat");
      };
      if (isTauri()) {
        void openInMainWindow(deviceId, projectId, tid).then((opened) => {
          if (!opened) openInline();
        });
        return;
      }
      openInline();
    },
    [deviceId, openInMainWindow, projectId, tabs, threads],
  );

  const closeTab = useCallback((tabId: string) => {
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tabId);
      const next = prev.filter((t) => t.id !== tabId);
      if (activeTabId === tabId) {
        // Switch to adjacent tab or clear
        const newActive = next[Math.min(idx, next.length - 1)];
        setActiveTabId(newActive?.id ?? "");
        setThreadId(newActive?.threadId ?? "");
        if (newActive) setDeviceId(newActive.deviceId);
        if (!newActive) setStage("threads");
      }
      return next;
    });
  }, [activeTabId]);

  const switchTab = useCallback((tabId: string) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (tab) {
      setActiveTabId(tabId);
      setDeviceId(tab.deviceId);
      setThreadId(tab.threadId);
      setStage("chat");
    }
  }, [tabs]);

  const openPairing = useCallback(() => {
    setPairing(true);
    setPairError(null);
    setError(null);
  }, []);

  const closePairing = useCallback(() => {
    if (pairBusy) return;
    setPairing(false);
    setPairText("");
    setPairError(null);
  }, [pairBusy]);

  const switchPairMode = useCallback((mode: "code" | "json") => {
    setPairMode(mode);
    setPairText("");
    setPairError(null);
  }, []);

  const closeCreateProject = useCallback(() => {
    setCreatingProject(false);
    setBrowsingDir(false);
    setNewProjectName("");
    setNewProjectPath("");
    autoProjectName.current = "";
  }, []);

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

  // --- keyboard back navigation ---
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || removeTarget || relayTarget || browsingDir) return;
      if (pairing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closePairing();
        return;
      }
      if (creatingProject) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeCreateProject();
        return;
      }
      if (creatingThread) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setCreatingThread(false);
        return;
      }
      if (window.innerWidth <= 768 && stage !== "devices") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setStage((prev) =>
          prev === "chat"
            ? "threads"
            : prev === "threads"
              ? "projects"
              : "devices",
        );
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    browsingDir,
    closeCreateProject,
    closePairing,
    creatingProject,
    creatingThread,
    pairing,
    relayTarget,
    removeTarget,
    stage,
  ]);

  // --- load devices ---
  useEffect(() => {
    let cancelled = false;
    let eventVersion = 0;
    const latestEvents = new Map<
      string,
      { version: number; event: ControllerDeviceEvent }
    >();
    const load = async () => {
      const version = eventVersion;
      try {
        const list = await api.listDevices();
        if (!cancelled) {
          // Native list replies may predate a disconnect delivered while IPC was pending.
          setDevices((previous) =>
            list.map((device) => {
              const latest = latestEvents.get(device.device_id);
              const newerEvent = latest && latest.version > version ? latest.event : undefined;
              const prior = previous.find((d) => d.device_id === device.device_id);
              return {
                ...device,
                state: (newerEvent?.state as ControllerDevice["state"]) ?? device.state,
                path_kind:
                  (newerEvent?.path_kind as ControllerDevice["path_kind"]) ??
                  device.path_kind ?? prior?.path_kind ?? null,
                detail:
                  newerEvent !== undefined
                    ? (newerEvent.detail ?? null)
                    : (device.state === "connected" ? null : (prior?.detail ?? null)),
              };
            }),
          );
          setDeviceId((prev) =>
            list.some((d) => d.device_id === prev)
              ? prev
              : (list[0]?.device_id ?? ""),
          );
          if (!list.length) {
            setStage("devices");
          }
        }
      } catch (e) {
        if (!cancelled) setError(normalizeError(e).message);
      }
    };
    const timer = setInterval(() => void load(), 5000);
    let unsub: (() => void) | undefined;
    void api
      .subscribe((event: ControllerDeviceEvent) => {
        if (cancelled) return;
        latestEvents.set(event.device_id, { version: ++eventVersion, event });
        setDevices((prev) =>
          prev.map((d) =>
            d.device_id === event.device_id
              ? {
                  ...d,
                  state: event.state as ControllerDevice["state"],
                  path_kind:
                    (event.path_kind as ControllerDevice["path_kind"]) ??
                    d.path_kind,
                  detail:
                    event.detail ?? (event.state === "connected" ? null : d.detail ?? null),
                }
              : d,
          ),
        );
      })
      .then((fn) => {
        if (cancelled) { fn(); return; }
        unsub = fn;
        void load();
      })
      .catch((cause) => {
        if (!cancelled) { setError(normalizeError(cause).message); void load(); }
      });
    return () => {
      cancelled = true;
      clearInterval(timer);
      unsub?.();
    };
  }, [api]);

  // Reset catalog ownership only when the remote identity changes.
  useEffect(() => {
    setProjects([]);
    setProjectId("");
    setClaudeSupported(false);
    setCatalogError(null);
    setCreatingProject(false);
    setBrowsingDir(false);
    autoProjectName.current = "";
  }, [api, deviceId]);

  const deviceDetail = device?.detail ?? null;
  const deviceState = device?.state ?? null;

  // Pool insertion starts a background dial; it does not mean RPCs are ready.
  useEffect(() => {
    let cancelled = false;
    if (!deviceId) return;
    if (!deviceConnected) {
      setCatalogError(
        deviceState === "failed" && deviceDetail
          ? `远程设备连接失败（${deviceDetail}），正在等待连接恢复。`
          : "远程设备连接尚未就绪，正在等待连接恢复。",
      );
      return;
    }
    let loading = false;
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const [projectResult, environmentResult] = await Promise.allSettled([
          api.listProjects(deviceId), api.describeEnvironment(deviceId),
        ]);
        if (cancelled) return;
        const failures: string[] = [];
        if (projectResult.status === "fulfilled") {
          const list = projectResult.value;
          setProjects(list);
          setProjectId(prev => list.some(p => p.id === prev) ? prev : (list[0]?.id ?? ""));
        } else {
          const failure = normalizeError(projectResult.reason);
          failures.push(`同步项目失败（${failure.code}）：${failure.message}`);
        }
        if (environmentResult.status === "fulfilled") {
          setClaudeSupported(environmentResult.value.capabilities.includes("managed_claude_v1"));
        } else {
          const failure = normalizeError(environmentResult.reason);
          failures.push(`同步 Agent 能力失败（${failure.code}）：${failure.message}`);
        }
        setCatalogError(failures.join("；") || null);
      } finally { loading = false; }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, deviceId, deviceConnected, deviceState, deviceDetail]);

  // --- load threads when project changes ---
  useEffect(() => {
    let cancelled = false;
    setThreads([]);
    setThreadId("");
    setThreadListError(null);
    setCreatingThread(false);
    if (!projectId || !deviceId) return;
    const load = async () => {
      try {
        const list = await api.listThreads(deviceId, projectId);
        if (!cancelled) { setThreads(list); setThreadListError(null); }
      } catch (e) {
        const failure = normalizeError(e);
        if (!cancelled) setThreadListError(`同步对话列表失败（${failure.code}）：${failure.message}`);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, deviceId, projectId]);

  // --- actions ---
  const action = useCallback(
    async (op: () => Promise<unknown>) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        await op();
      } catch (e) {
        setError(normalizeError(e).message);
      } finally {
        setBusy(false);
      }
    },
    [busy],
  );

  const doPair = useCallback(async () => {
    if (pairBusy || !pairReady) return;
    setPairBusy(true);
    setPairError(null);
    try {
      const paired =
        pairMode === "code"
          ? await api.pairByCode(pairText.trim())
          : await api.pair(pairText.trim());
      setPairText("");
      setPairing(false);
      const list = await api.listDevices();
      setDevices(list);
      setDeviceId(paired.device_id || list[list.length - 1]?.device_id || "");
      setStage("devices");
    } catch (e) {
      setPairError(normalizeError(e).message);
    } finally {
      setPairBusy(false);
    }
  }, [api, pairText, pairBusy, pairMode, pairReady]);

  const saveDeviceRelay = useCallback(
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
        setRelayError(normalizeError(e).message);
      } finally {
        setRelayBusy(false);
      }
    },
    [api, relayBusy, relayTarget],
  );

  const confirmRemove = useCallback(async () => {
    if (!removeTarget) return;
    const targetId = removeTarget.device_id;
    await action(async () => {
      await api.removeDevice(targetId);
      const list = await api.listDevices();
      setDevices(list);
      setRemoveTarget(null);
      setTabs(prev => prev.filter(tab => tab.deviceId !== targetId));
      if (deviceId === targetId) {
        setDeviceId(list[0]?.device_id ?? "");
        setProjectId("");
        setThreadId("");
        setStage("devices");
      }
    });
  }, [action, api, deviceId, removeTarget]);

  const selectDevice = (id: string) => {
    setDeviceId(id);
    setStage("projects");
  };

  const selectProject = (id: string) => {
    setProjectId(id);
    setStage("threads");
  };

  const selectThread = (id: string) => {
    openTab(id);
  };

  // --- render ---
  return (
    <div
      className="console-layout"
      data-stage={stage}
      data-pairing={pairing ? "true" : "false"}
    >
      {/* Left panel: pairing / remote devices / projects */}
      <aside className="console-left">
        {pairing && (
          <div className="console-pair-sheet">
            <div className="console-subbar console-narrow-only">
              <button
                type="button"
                className="icon-button"
                aria-label="返回远程设备"
                disabled={pairBusy}
                onClick={closePairing}
              >
                <Icon name="arrow" size={14} />
              </button>
              <div className="console-subbar-title">
                <h2>配对远程设备</h2>
              </div>
            </div>

            <div className="console-pair-body">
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
                  onClick={() => switchPairMode("code")}
                >
                  配对码
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={pairMode === "json"}
                  className={`view-tab ${pairMode === "json" ? "active" : ""}`}
                  onClick={() => switchPairMode("json")}
                >
                  JSON
                </button>
              </div>

              {pairMode === "code" ? (
                <div className="console-pair-field">
                  <label htmlFor="console-pair-code">输入 6 位配对码</label>
                  <input
                    id="console-pair-code"
                    className="console-pair-code-input"
                    placeholder="ABC-123"
                    value={pairText}
                    onChange={(e) => setPairText(formatPairCode(e.target.value))}
                    maxLength={7}
                    autoComplete="off"
                    spellCheck={false}
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void doPair();
                    }}
                  />
                  <p className="subtle">
                    在另一台 Mac 的「配对新设备」中生成配对码，2 分钟内有效。
                  </p>
                </div>
              ) : (
                <div className="console-pair-field">
                  <label htmlFor="console-pair-json">粘贴邀请 JSON</label>
                  <textarea
                    id="console-pair-json"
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

              <div className="console-pair-actions">
                <button
                  type="button"
                  className="button secondary"
                  onClick={closePairing}
                  disabled={pairBusy}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => void doPair()}
                  disabled={pairBusy || !pairReady}
                >
                  {pairBusy ? "配对中…" : "配对"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Devices section */}
        <div className="console-devices-section">
          {devices.length ? (
            <>
              <div className="section-head">
                <h2>远程设备</h2>
                <div className="console-head-actions">
                  <button
                    type="button"
                    className="text-button"
                    title="在独立主窗口打开工作台"
                    onClick={() => void openInMainWindow(deviceId || undefined)}
                  >
                    打开工作台
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={openPairing}
                  >
                    + 配对
                  </button>
                </div>
              </div>
              <div className="console-list-group">
                {devices.map((d) => (
                  <div
                    key={d.device_id}
                    className={`console-device-item ${deviceId === d.device_id ? "active" : ""}`}
                  >
                    <button
                      type="button"
                      className="console-device-select"
                      onClick={() => selectDevice(d.device_id)}
                    >
                      <span className="device-icon console-row-icon">
                        <Icon name="laptop" size={15} />
                      </span>
                      <div className="console-device-info">
                        <span className="name" title={d.name}>
                          {d.name}
                        </span>
                        <small className="console-device-meta">
                          <span
                            className={`status-dot ${deviceStatusTone(d.state)}`}
                          />
                          {deviceStatusLabel(d)}
                        </small>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="icon-button relay-button"
                      aria-label={`中继设置 ${d.name}`}
                      title="中继设置"
                      onClick={() => {
                        setRelayError(null);
                        setRelayTarget(d);
                      }}
                    >
                      <Icon name="settings" size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-button revoke-button"
                      aria-label={`移除 ${d.name}`}
                      onClick={() => setRemoveTarget(d)}
                    >
                      <Icon name="close" size={12} />
                    </button>
                    <span
                      className="console-chevron console-narrow-only"
                      aria-hidden="true"
                    >
                      <Icon name="chevron" size={13} />
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            !pairing && (
              <div className="console-center-empty">
                <EmptyState
                  title="尚未配对远程设备"
                  description="连接另一台 Mac，或直接打开本机工作台管理本地项目与对话。"
                  icon="laptop"
                >
                  <button
                    type="button"
                    className="button primary full"
                    onClick={openPairing}
                  >
                    配对远程设备
                  </button>
                  <button
                    type="button"
                    className="button secondary full"
                    style={{ marginTop: 8 }}
                    onClick={() => void openInMainWindow(LOCAL_DEVICE_ID)}
                  >
                    打开本机工作台
                  </button>
                </EmptyState>
              </div>
            )
          )}
        </div>

        {/* Projects section */}
        {deviceId && (
          <div className="console-projects-section">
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
              <>
                <div className="console-subbar console-narrow-only">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={creatingProject ? "返回项目列表" : "返回远程设备"}
                    onClick={() =>
                      creatingProject
                        ? closeCreateProject()
                        : setStage("devices")
                    }
                  >
                    <Icon name="arrow" size={14} />
                  </button>
                  <div className="console-subbar-title">
                    {creatingProject ? (
                      <>
                        <h2>新建项目</h2>
                        <small title={device?.name}>
                          {device?.name ?? "远程设备"}
                        </small>
                      </>
                    ) : (
                      <>
                        <h2 title={device?.name}>
                          {device?.name ?? "远程设备"}
                        </h2>
                        {device && (
                          <small className="console-device-meta">
                            <span
                              className={`status-dot ${deviceStatusTone(device.state)}`}
                            />
                            {deviceStatusLabel(device)}
                          </small>
                        )}
                      </>
                    )}
                  </div>
                  {!creatingProject && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => setCreatingProject(true)}
                    >
                      + 添加
                    </button>
                  )}
                </div>

                <div className="console-section-body">
                  <div className="section-head console-wide-only">
                    <h2>项目</h2>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        creatingProject
                          ? closeCreateProject()
                          : setCreatingProject(true)
                      }
                    >
                      {creatingProject ? "取消" : "+ 添加"}
                    </button>
                  </div>

                  {creatingProject && (
                    <form
                      className="console-inline-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void action(async () => {
                          const created = await api.createProject(
                            deviceId,
                            newId(),
                            newProjectPath.trim(),
                            newProjectName.trim(),
                          );
                          const updated = await api.listProjects(deviceId);
                          if (selection.current.deviceId !== deviceId) return;
                          setProjects(updated);
                          setProjectId(created.id);
                          closeCreateProject();
                          const opened = await openInMainWindow(
                            deviceId,
                            created.id,
                          );
                          if (!opened) {
                            setStage("threads");
                          }
                        });
                      }}
                    >
                      <div className="field">
                        <label htmlFor="console-project-path">远程目录</label>
                        <div className="input-row">
                          <input
                            id="console-project-path"
                            value={newProjectPath}
                            onChange={(e) => setNewProjectPath(e.target.value)}
                            placeholder="/Users/…/project"
                            required
                          />
                          <button
                            type="button"
                            className="button secondary compact"
                            disabled={busy}
                            onClick={() => setBrowsingDir(true)}
                          >
                            选择
                          </button>
                        </div>
                        <p className="subtle console-field-hint">
                          点击「选择」浏览远程 Mac 目录，或手动输入路径。
                        </p>
                      </div>
                      <div className="field">
                        <label htmlFor="console-project-name">项目名称</label>
                        <input
                          id="console-project-name"
                          value={newProjectName}
                          onChange={(e) => setNewProjectName(e.target.value)}
                          placeholder="选择目录后自动填充"
                          required
                          maxLength={128}
                        />
                      </div>
                      <div className="console-pair-actions">
                        <button
                          type="button"
                          className="button secondary"
                          onClick={closeCreateProject}
                          disabled={busy}
                        >
                          取消
                        </button>
                        <button
                          type="submit"
                          className="button primary"
                          disabled={
                            busy ||
                            !newProjectPath.trim() ||
                            !newProjectName.trim()
                          }
                        >
                          {busy ? "创建中…" : "创建"}
                        </button>
                      </div>
                    </form>
                  )}

                  {projects.length ? (
                    <div className="console-list-group">
                      {projects.map((p) => (
                        <button
                          type="button"
                          key={p.id}
                          className={`console-nav-row ${projectId === p.id ? "active" : ""}`}
                          onClick={() => selectProject(p.id)}
                        >
                          <span className="console-row-badge">
                            <Icon name="folder" size={14} />
                          </span>
                          <div className="console-device-info">
                            <span className="name" title={p.name}>
                              {p.name}
                            </span>
                            <small title={p.canonical_root}>
                              {p.canonical_root}
                            </small>
                          </div>
                          <span
                            className="console-chevron console-narrow-only"
                            aria-hidden="true"
                          >
                            <Icon name="chevron" size={13} />
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    !creatingProject && (
                      <div className="console-center-empty">
                        <EmptyState
                          title="暂无共享项目"
                          description="在这台 Mac 上添加项目目录，开始与远程 Agent 协作。"
                          icon="folder"
                        >
                          <button
                            type="button"
                            className="button primary full"
                            onClick={() => setCreatingProject(true)}
                          >
                            添加项目
                          </button>
                        </EmptyState>
                      </div>
                    )
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </aside>

      {/* Middle panel: thread list */}
      <div className="console-middle">
        {projectId && deviceId ? (
          <>
            <div className="console-subbar console-narrow-only">
              <button
                type="button"
                className="icon-button"
                aria-label="返回项目列表"
                onClick={() => setStage("projects")}
              >
                <Icon name="arrow" size={14} />
              </button>
              <div className="console-subbar-title">
                <h2 title={project?.name}>{project?.name ?? "项目"}</h2>
                {device && <small>{device.name}</small>}
              </div>
              <button
                type="button"
                className="text-button"
                onClick={() => setCreatingThread((v) => !v)}
              >
                {creatingThread ? "取消" : "+ 新建"}
              </button>
            </div>

            <div className="console-section-body">
              <div className="section-head console-wide-only">
                <h2>对话</h2>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setCreatingThread((v) => !v)}
                >
                  {creatingThread ? "取消" : "+ 新建"}
                </button>
              </div>

              {creatingThread && (
                <form
                  className="console-inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void action(async () => {
                      const created = await api.createThread(
                        deviceId,
                        newId(),
                        projectId,
                        newThreadProvider,
                        newThreadTitle.trim() || "新对话",
                      );
                      const updated = await api.listThreads(deviceId, projectId);
                      if (selection.current.deviceId !== deviceId || selection.current.projectId !== projectId) return;
                      setThreads(updated);
                      openTab(created.id, created.title);
                      setNewThreadTitle("");
                      setCreatingThread(false);
                    });
                  }}
                >
                  <div className="field">
                    <label htmlFor="console-thread-provider">Agent</label>
                    <select
                      id="console-thread-provider"
                      value={newThreadProvider}
                      onChange={(e) => setNewThreadProvider(e.target.value)}
                    >
                      <option value="codex">Codex</option>
                      <option value="claude" disabled={!claudeSupported}>
                        Claude{claudeSupported ? "" : "（需更新）"}
                      </option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="console-thread-title">对话标题</label>
                    <input
                      id="console-thread-title"
                      value={newThreadTitle}
                      onChange={(e) => setNewThreadTitle(e.target.value)}
                      placeholder="例如：排查构建失败"
                      maxLength={128}
                    />
                  </div>
                  <div className="console-pair-actions">
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => setCreatingThread(false)}
                      disabled={busy}
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="button primary"
                      disabled={busy}
                    >
                      {busy ? "创建中…" : "新建"}
                    </button>
                  </div>
                </form>
              )}

              {threads.length ? (
                <div className="console-thread-list console-list-group">
                  {threads.map((t) => (
                    <button
                      type="button"
                      key={t.id}
                      className={`console-nav-row ${threadId === t.id ? "active" : ""}`}
                      onClick={() => selectThread(t.id)}
                    >
                      <span className="console-row-badge">
                        <Icon name="chat" size={14} />
                      </span>
                      <div className="console-device-info">
                        <span className="name" title={t.title}>
                          {t.title}
                        </span>
                        <small className="console-device-meta">
                          {active(t.status) && (
                            <span className="status-dot connecting" />
                          )}
                          {providerLabel(t.provider_id)} ·{" "}
                          {statusText(t.status)}
                        </small>
                      </div>
                      <span
                        className="console-chevron console-narrow-only"
                        aria-hidden="true"
                      >
                        <Icon name="chevron" size={13} />
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                !creatingThread && (
                  <div className="console-center-empty">
                    <EmptyState
                      title="还没有对话"
                      description="新建一个对话，向远程 Agent 发送任务指令。"
                      icon="chat"
                    >
                      <button
                        type="button"
                        className="button primary full"
                        onClick={() => setCreatingThread(true)}
                      >
                        新建对话
                      </button>
                    </EmptyState>
                  </div>
                )
              )}
            </div>
          </>
        ) : (
          <div className="console-empty-middle">
            <p className="subtle">
              {deviceId ? "选择一个项目" : "选择一台远程设备"}
            </p>
          </div>
        )}
      </div>

      {/* Right panel: tab bar + chat panels */}
      <section className="console-right">
        {tabs.length > 0 ? (
          <>
            <div className="console-tab-bar">
              <div className="console-tab-list" role="tablist">
                {tabs.map((tab) => (
                  <div
                    key={tab.id}
                    className={`console-tab ${tab.id === activeTabId ? "active" : ""}`}
                    title={tab.label}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tab.id === activeTabId}
                      className="console-tab-trigger"
                      onClick={() => switchTab(tab.id)}
                    >
                      {active(tab.status) && <span className="status-dot connecting" />}
                      <span className="console-tab-label">{tab.label}</span>
                    </button>
                    <button
                      type="button"
                      className="console-tab-close"
                      aria-label={`关闭 ${tab.label}`}
                      onClick={() => closeTab(tab.id)}
                    >
                      <Icon name="close" size={10} />
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="console-tab-add"
                aria-label="新建对话标签"
                onClick={() => setCreatingThread(true)}
                title="新建对话"
              >
                +
              </button>
            </div>
            <div className="console-tab-panels">
              {tabs.map((tab) => (
                <div
                  key={tab.id}
                  role="tabpanel"
                  className="console-tab-panel"
                  hidden={tab.id !== activeTabId}
                >
                  {/* Keep tab state alive; only the active tab owns a poll loop. */}
                    <ConsoleChat
                      api={api}
                      deviceId={tab.deviceId}
                      threadId={tab.threadId}
                      active={tab.id === activeTabId}
                      deviceConnected={devices.some(d => d.device_id === tab.deviceId && d.state === "connected")}
                      onTitle={(title) => setTabs((prev) => prev.map((t) => t.id === tab.id && t.label !== title ? { ...t, label: title } : t))}
                      onStatus={(status) => setTabs((prev) => prev.map((t) => t.id === tab.id && t.status !== status ? { ...t, status } : t))}
                    />
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="console-empty-right">
            <button
              type="button"
              className="icon-button console-narrow-only"
              aria-label="返回对话列表"
              onClick={() => setStage("threads")}
            >
              <Icon name="arrow" size={14} />
            </button>
            <EmptyState
              title="选择或新建对话"
              description="从左侧选择对话打开标签页，或点击「+ 新建」创建新对话。支持同时打开多个 Agent 标签页。"
              icon="terminal"
            />
          </div>
        )}
      </section>

      {(error ?? catalogError ?? threadListError) && (
        <div className="console-error-bar" role="alert">
          <Icon name="alert" size={14} />
          <span>{error ?? catalogError ?? threadListError}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="关闭错误提示"
            onClick={() => { setError(null); setCatalogError(null); setThreadListError(null); }}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      )}

      {relayTarget && (
        <DeviceRelayDialog
          device={relayTarget}
          busy={relayBusy}
          error={relayError}
          onSave={saveDeviceRelay}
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
          onConfirm={() => void confirmRemove()}
        >
          <p>
            确定移除 <strong>{removeTarget.name}</strong>？
          </p>
          <p>移除后将断开连接，需要重新配对才能再次控制这台 Mac。</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
