// Imported only behind import.meta.env.DEV in main.tsx. Never used as a runtime fallback.
import type { Bridge } from "./bridge";
import type { ControllerBridge } from "./controllerBridge";
import type { ControllerDevice } from "./controllerTypes";
import type { Snapshot, ThreadSnapshot } from "./types";

export function previewBridge(state: string): Bridge {
  const snapshot: Snapshot = {
    service_instance: "preview",
    revision: "1",
    status: {
      running: true,
      uptime_secs: 15780,
      network: {
        state: state === "error" ? "error" : "ready",
        endpoint_id: "preview-endpoint-not-a-real-device",
        detail:
          state === "error" ? "iroh 端点连接中断，请检查网络后重试。" : null,
      },
      active_processes: state === "empty" ? 0 : 1,
      connected_devices: state === "empty" || state === "error" ? 0 : 1,
    },
    agents: [
      {
        id: "claude",
        name: "Claude Code",
        version: "2.1.314",
        status: "version_mismatch",
        validation: "unverified",
        capabilities: [],
        diagnostic: "当前版本尚未验证控制能力。",
      },
      {
        id: "codex",
        name: "Codex CLI",
        version: "0.165.0",
        status: state === "empty" ? "available" : "running",
        validation: "verified",
        capabilities: ["stdio"],
        diagnostic: null,
      },
    ],
    devices:
      state === "empty"
        ? []
        : [
            {
              device_id: "preview-phone",
              name: "iPhone 16 Pro",
              paired_at: new Date().toISOString(),
              last_seen: new Date().toISOString(),
              connection: state === "error" ? "offline" : "online",
              permissions: ["view", "session", "task", "approval"],
            },
            {
              device_id: "preview-tablet",
              name: "iPad Air",
              paired_at: new Date().toISOString(),
              last_seen: new Date(Date.now() - 7200000).toISOString(),
              connection: "offline",
              permissions: ["view"],
            },
          ],
    processes:
      state === "empty"
        ? []
        : [
            {
              process_id: "preview-process",
              generation: "1",
              agent_id: "codex",
              owner_device_id: "preview-phone",
              pid: 4521,
              state: "running",
              started_at: new Date().toISOString(),
              exit_code: null,
            },
          ],
    pairing: {
      session_id: null,
      expires_at: null,
      request: null,
      state: "idle",
    },
    settings: { device_name: "MacBook Pro" },
  };
  const unavailable = async (): Promise<never> => {
    throw { code: "preview", message: "这是界面预览，操作不会修改本机服务。" };
  };
  const managed: ThreadSnapshot = { environment_id: "preview", sequence: "1", thread: { id: "preview-thread", project_id: "preview-project", provider_id: "codex", title: "检查项目构建", cwd: "/Users/demo/project", status: "idle", revision: "1", created_at: "now", updated_at: "now" }, messages: [{ id: "user", thread_id: "preview-thread", run_id: "run", client_message_id: "input", role: "user", content: { text: "检查构建配置，并解释需要修改的地方。" }, revision: "1" }, { id: "answer", thread_id: "preview-thread", run_id: "run", client_message_id: null, role: "assistant", content: { text: "示例回复：项目构建已完成。手机和 Mac 会显示同一份消息记录。" }, revision: "1" }], runs: [], approvals: [], has_older_messages: false };
  return {
    managedEnvironment: async () => ({
      environment_id: "preview-local",
      capabilities: [
        "managed_execution_v1",
        "managed_image_attachments_v1",
        "managed_claude_v1",
        "managed_models_v1",
        "managed_provider_switch_v1",
      ],
    }),
    localAgentModels: async (agentId: string) =>
      agentId === "claude"
        ? [
            { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
            { id: "claude-opus-4-1", name: "Claude Opus 4.1" },
          ]
        : [
            { id: "gpt-5.4", name: "GPT-5.4" },
            { id: "gpt-5.3-codex", name: "GPT-5.3 Codex" },
          ],
    localGitBranches: async () => ({
      is_git_repo: true,
      repo_root: "/Users/demo/project",
      current_branch: "main",
      branches: ["main", "feat/workspace"],
    }),
    localListDirectory: async (path: string) => {
      const normalized = path.trim() || "~";
      if (normalized === "~" || normalized === "/Users/demo") {
        return {
          path: "/Users/demo",
          parent: null,
          entries: [
            { name: "project", path: "/Users/demo/project", is_project: true },
            { name: "workspace", path: "/Users/demo/workspace", is_project: false },
          ],
          truncated: false,
        };
      }
      return {
        path: normalized,
        parent: "/Users/demo",
        entries: [],
        truncated: false,
      };
    },
    localCreateDirectory: unavailable,
    openWorkspace: unavailable,
    managedProjects: async () => state === "managed" ? [{ id: "preview-project", name: "ArcLink 示例项目", canonical_root: "/Users/demo/project", created_at: "now", updated_at: "now" }] : [],
    managedCreateProject: unavailable,
    managedShareProject: unavailable,
    managedThreads: async () => state === "managed" ? [managed.thread] : [],
    managedCreateThread: async (_commandId: string, _projectId: string, _title: string, _providerId?: string) => unavailable(),
    managedSnapshot: async () => managed,
    managedWait: async () => { await new Promise(resolve => setTimeout(resolve, 20000)); return { environment_id: "preview", thread_id: "preview-thread", sequence: "1", events: [], has_more: false }; },
    managedHistory: unavailable,
    managedSend: unavailable,
    managedInterrupt: unavailable,
    managedApproval: unavailable,
    managedProviderSet: unavailable,
    managedModelSet: unavailable,
    updateStatus: unavailable,
    checkUpdate: unavailable,
    downloadUpdate: unavailable,
    installUpdate: unavailable,
    snapshot: async () => snapshot,
    subscribe: async () => () => {},
    refreshAgents: unavailable,
    startPairing: async () => ({
      session_id: "preview-pair",
      endpoint_id: "preview",
      token: "preview-not-a-real-token",
      expires_at: new Date(Date.now() + 120000).toISOString(),
      qr_payload: "agent-bridge:preview-only-not-a-pairing-invitation",
    }),
    publishPairCode: async () => ({ code: "ABC-123", expires_in: 120 }),
    cancelPairing: async () => {},
    approvePairing: unavailable,
    rejectPairing: unavailable,
    revokeDevice: unavailable,
    updateSettings: unavailable,
    getNetworkSettings: async () => ({
      enabled: false,
      relay_url: "https://iroh.classktv.com/",
      has_access_key: false,
    }),
    updateNetworkSettings: unavailable,
    getAutostart: async () => ({ enabled: false }),
    setAutostart: unavailable,
    getKeepAwake: async () => ({
      enabled: false,
      active: false,
      supported: true,
      error: null,
    }),
    setKeepAwake: unavailable,
    recentLogs: async () => ({
      text:
        state === "empty"
          ? ""
          : "[示例] ArcLink 本机服务已启动\n[示例] 等待设备连接\n",
      truncated: false,
    }),
    copyLogs: unavailable,
    exportLogs: unavailable,
    openLogs: unavailable,
    retry: unavailable,
    hide: unavailable,
    exit: unavailable,
  };
}

export function previewControllerBridge(state: string): ControllerBridge {
  const unavailable = async (): Promise<never> => {
    throw { code: "preview", message: "这是界面预览，操作不会修改远程连接。" };
  };
  const empty =
    state === "empty" ||
    state === "console-empty" ||
    state === "console-pair";
  const devices: ControllerDevice[] = empty
    ? []
    : [
        {
          device_id: "preview-mac-1",
          endpoint_id: "preview-endpoint-1",
          name: "Mac Studio（办公室）",
          relay_url: null,
          paired_at: new Date().toISOString(),
          last_seen: new Date().toISOString(),
          state: "connected",
          path_kind: "direct",
        },
        {
          device_id: "preview-mac-2",
          endpoint_id: "preview-endpoint-2",
          name: "MacBook Pro 16",
          relay_url: null,
          paired_at: new Date().toISOString(),
          last_seen: new Date(Date.now() - 3600000).toISOString(),
          state: "disconnected",
          path_kind: null,
        },
      ];
  const sampleThread: ThreadSnapshot = {
    environment_id: "preview-env",
    sequence: "1",
    thread: {
      id: "preview-thread-1",
      project_id: "preview-proj-1",
      provider_id: "codex",
      title: "检查桌面端控制台布局",
      cwd: "/Users/demo/arclink",
      status: "idle",
      revision: "1",
      created_at: "now",
      updated_at: "now",
    },
    messages: [
      {
        id: "m1",
        thread_id: "preview-thread-1",
        run_id: "r1",
        client_message_id: "c1",
        role: "user",
        content: { text: "帮我检查 320×480 弹窗的滚动条问题。" },
        revision: "1",
      },
      {
        id: "m2",
        thread_id: "preview-thread-1",
        run_id: "r1",
        client_message_id: null,
        role: "assistant",
        content: {
          text: "已排查完成：窄窗口下已切换为单栏层级导航，只保留当前视图的单一滚动容器。",
          provider_id: "codex",
        },
        revision: "1",
      },
    ],
    runs: [],
    approvals: [],
    has_older_messages: false,
  };
  return {
    listDevices: async () => devices,
    pair: unavailable,
    pairByCode: unavailable,
    removeDevice: unavailable,
    renameDevice: unavailable,
    updateDeviceRelay: unavailable,
    connect: unavailable,
    disconnect: unavailable,
    systemInfo: unavailable,
    listAgents: unavailable,
    listAgentProjects: unavailable,
    listAgentModels: async (_deviceId: string, agentId: string) =>
      agentId === "claude"
        ? [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }]
        : [{ id: "gpt-5.4", name: "GPT-5.4" }],
    listDirectory: async (_deviceId: string, path: string) => {
      const normalized = path.trim() || "~";
      if (normalized === "~" || normalized === "/Users/demo") {
        return {
          path: "/Users/demo",
          parent: null,
          entries: [
            { name: "workspace", path: "/Users/demo/workspace", is_project: false },
            { name: "Documents", path: "/Users/demo/Documents", is_project: false },
          ],
          truncated: false,
        };
      }
      if (normalized === "/Users/demo/workspace" || normalized === "~/workspace") {
        return {
          path: "/Users/demo/workspace",
          parent: "/Users/demo",
          entries: [
            {
              name: "all-work",
              path: "/Users/demo/workspace/all-work",
              is_project: true,
            },
            {
              name: "arclink-desktop",
              path: "/Users/demo/workspace/arclink-desktop",
              is_project: true,
            },
          ],
          truncated: false,
        };
      }
      return {
        path: normalized,
        parent: "/Users/demo/workspace",
        entries: [],
        truncated: false,
      };
    },
    createDirectory: unavailable,
    listGitBranches: async () => ({
      is_git_repo: true,
      repo_root: "/Users/demo/workspace/arclink-desktop",
      current_branch: "main",
      branches: ["main", "dev"],
    }),
    prepareWorkspace: unavailable,
    describeEnvironment: async () => ({
      environment_id: "preview-env",
      capabilities: [
        "managed_execution_v1",
        "managed_image_attachments_v1",
        "managed_claude_v1",
        "managed_models_v1",
        "managed_provider_switch_v1",
      ],
    }),
    listProjects: async () =>
      empty
        ? []
        : [
            {
              id: "preview-proj-1",
              name: "arclink-desktop",
              canonical_root: "/Users/demo/workspace/arclink-desktop",
              created_at: "now",
              updated_at: "now",
            },
          ],
    createProject: unavailable,
    listThreads: async () => (empty ? [] : [sampleThread.thread]),
    createThread: unavailable,
    threadSnapshot: async () => sampleThread,
    threadWait: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20000));
      return {
        environment_id: "preview-env",
        thread_id: "preview-thread-1",
        sequence: "1",
        events: [],
        has_more: false,
      };
    },
    threadHistory: unavailable,
    threadSend: unavailable,
    threadInterrupt: unavailable,
    threadApproval: unavailable,
    threadSetProvider: unavailable,
    threadSetModel: unavailable,
    listProcesses: unavailable,
    startProcess: unavailable,
    stopProcess: unavailable,
    attachIo: unavailable,
    writeStdin: unavailable,
    detachIo: unavailable,
    subscribe: async () => () => {},
    subscribeIo: async () => () => {},
    openWorkspace: unavailable,
    subscribeWorkspaceFocus: async () => () => {},
  };
}
