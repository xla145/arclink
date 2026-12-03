import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  KeepAwakeStatus,
  RecentLogs,
  UpdateStatus,
  NetworkSettings,
  NetworkUpdate,
  AppSettings,
  AutostartStatus,
  BridgeError,
  PairSession,
  Snapshot,
  ManagedProject, ManagedThread, ThreadSnapshot, ThreadReplay, ThreadHistory,
} from "./types";
import type {
  AgentModel,
  GitBranchInfo,
  RemoteDirectoryListing,
} from "./controllerTypes";

export function normalizeError(error: unknown): BridgeError {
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
    message: typeof error === "string" ? error : "操作失败，请重试或查看日志。",
  };
}

async function call<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!isTauri())
    throw {
      code: "desktop_required",
      message: "请在 ArcLink 桌面客户端中打开。浏览器无法访问本机服务。",
    } satisfies BridgeError;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A user may leave the native save dialog open beyond the normal IPC timeout.
    if (command === "export_recent_logs") return await invoke<T>(command, args);
    const isWait =
      command === "managed_call" &&
      args &&
      args.operation === "threads.wait";
    const readOnly =
      command.startsWith("get_") ||
      command === "refresh_agents" ||
      (command === "managed_call" &&
        typeof args?.operation === "string" &&
        [
          "environment.describe",
          "projects.list",
          "threads.list",
          "threads.snapshot",
          "threads.wait",
          "threads.history",
          "directories.list",
          "agents.models",
          "git.branches",
        ].includes(args.operation));
    const timeout = isWait ? 60_000 : 30_000;
    return await Promise.race([
      invoke<T>(command, args),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject({
              code: readOnly ? "timeout" : "outcome_unknown",
              message: readOnly
                ? "读取本机状态超时，请重试。"
                : "操作超时，结果尚不确定。请刷新状态后再决定是否重试。",
            } satisfies BridgeError),
          timeout,
        );
      }),
    ]);
  } catch (error) {
    throw normalizeError(error);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const bridge = {
  managedEnvironment: () => call<{ environment_id?: string; capabilities: string[] }>("managed_call", { operation: "environment.describe", request: {} }),
  localListDirectory: (path: string) => call<RemoteDirectoryListing>("managed_call", { operation: "directories.list", request: { path } }),
  localCreateDirectory: (parent: string, name: string) => call<RemoteDirectoryListing>("managed_call", { operation: "directories.create", request: { parent, name } }),
  localAgentModels: (agentId: string) => call<AgentModel[]>("managed_call", { operation: "agents.models", request: { agent_id: agentId } }),
  localGitBranches: (path: string) => call<GitBranchInfo>("managed_call", { operation: "git.branches", request: { path } }),
  openWorkspace: (
    deviceId?: string | null,
    projectId?: string | null,
    threadId?: string | null,
  ) =>
    call<void>("open_workspace", {
      deviceId: deviceId ?? null,
      projectId: projectId ?? null,
      threadId: threadId ?? null,
    }),
  managedProjects: () => call<ManagedProject[]>("managed_call", { operation: "projects.list", request: {} }),
  managedCreateProject: (commandId: string, path: string, name: string) => call<ManagedProject>("managed_call", { operation: "projects.create", request: { command_id: commandId, path, name } }),
  managedShareProject: (projectId: string, deviceId: string) => call<void>("managed_call", { operation: "projects.share", request: { project_id: projectId, device_id: deviceId } }),
  managedThreads: (projectId: string) => call<ManagedThread[]>("managed_call", { operation: "threads.list", request: { project_id: projectId } }),
  managedCreateThread: (commandId: string, projectId: string, title: string, providerId = "codex") => call<ManagedThread>("managed_call", { operation: "threads.create", request: { command_id: commandId, project_id: projectId, provider_id: providerId, title } }),
  managedSnapshot: (threadId: string) => call<ThreadSnapshot>("managed_call", { operation: "threads.snapshot", request: { thread_id: threadId } }),
  managedWait: (environmentId: string, threadId: string, afterSequence: string) => call<ThreadReplay>("managed_call", { operation: "threads.wait", request: { environment_id: environmentId, thread_id: threadId, after_sequence: afterSequence } }),
  managedHistory: (threadId: string, beforeId: string | null) => call<ThreadHistory>("managed_call", { operation: "threads.history", request: { thread_id: threadId, before_id: beforeId } }),
  managedSend: (
    commandId: string,
    threadId: string,
    clientMessageId: string,
    text: string,
    expectedRevision: string,
    images?: string[],
  ) => call<unknown>("managed_call", {
    operation: "threads.send",
    request: {
      command_id: commandId,
      thread_id: threadId,
      client_message_id: clientMessageId,
      text,
      expected_revision: expectedRevision,
      ...(images?.length ? { images } : {}),
    },
  }),
  managedProviderSet: (commandId: string, threadId: string, providerId: string, model: string | null, expectedRevision: string) => call<ManagedThread>("managed_call", { operation: "threads.provider.set", request: { command_id: commandId, thread_id: threadId, provider_id: providerId, model, expected_revision: expectedRevision } }),
  managedModelSet: (commandId: string, threadId: string, model: string | null, expectedRevision: string) => call<ManagedThread>("managed_call", { operation: "threads.model.set", request: { command_id: commandId, thread_id: threadId, model, expected_revision: expectedRevision } }),
  managedInterrupt: (commandId: string, threadId: string) => call<unknown>("managed_call", { operation: "threads.interrupt", request: { command_id: commandId, thread_id: threadId } }),
  managedApproval: (commandId: string, threadId: string, approvalId: string, approved: boolean) => call<unknown>("managed_call", { operation: "threads.approval", request: { command_id: commandId, thread_id: threadId, approval_id: approvalId, approved } }),
  updateStatus: () => call<UpdateStatus>("get_update_status"),
  checkUpdate: (startup = false) =>
    call<UpdateStatus>("check_for_update", { startup }),
  downloadUpdate: (version: string) =>
    call<UpdateStatus>("download_update", { version }),
  installUpdate: (version: string, confirmed: boolean) =>
    call<UpdateStatus>("install_update", { version, confirmed }),
  snapshot: () => call<Snapshot>("get_snapshot"),
  refreshAgents: () => call<void>("refresh_agents"),
  startPairing: () => call<PairSession>("start_pairing"),
  publishPairCode: () => call<{ code: string; expires_in: number }>("publish_pair_code"),
  cancelPairing: (sessionId: string | null) =>
    call<void>("cancel_pairing", { sessionId }),
  approvePairing: (requestId: string, permissions: string[]) =>
    call<void>("approve_pairing", { requestId, permissions }),
  rejectPairing: (requestId: string) =>
    call<void>("reject_pairing", { requestId }),
  revokeDevice: (deviceId: string) => call<void>("revoke_device", { deviceId }),
  updateSettings: (settings: AppSettings) =>
    call<void>("update_settings", { settings }),
  getNetworkSettings: () => call<NetworkSettings>("get_network_settings"),
  updateNetworkSettings: (settings: NetworkUpdate) =>
    call<NetworkSettings>("update_network_settings", { settings }),
  getAutostart: () => call<AutostartStatus>("get_autostart"),
  setAutostart: (enabled: boolean) =>
    call<AutostartStatus>("set_autostart", { enabled }),
  getKeepAwake: () => call<KeepAwakeStatus>("get_keep_awake"),
  setKeepAwake: (enabled: boolean) =>
    call<KeepAwakeStatus>("set_keep_awake", { enabled }),
  recentLogs: () => call<RecentLogs>("get_recent_logs"),
  copyLogs: () => call<void>("copy_recent_logs"),
  exportLogs: () => call<boolean>("export_recent_logs"),
  openLogs: () => call<void>("open_logs"),
  retry: () => call<void>("retry_daemon"),
  hide: () => call<void>("hide_panel"),
  exit: (confirmed: boolean) => call<void>("request_exit", { confirmed }),
  subscribe: async (
    onSnapshot: (snapshot: Snapshot) => void,
    onChanged: () => void,
    onSettings: () => void,
    onExit: () => void,
  ) => {
    if (!isTauri()) return () => {};
    const cleanup: Array<() => void> = [];
    try {
      cleanup.push(
        await listen<Snapshot>("bridge-snapshot", (event) =>
          onSnapshot(event.payload),
        ),
      );
      cleanup.push(await listen("bridge-changed", onChanged));
      cleanup.push(await listen("show-settings", onSettings));
      cleanup.push(await listen("confirm-exit", onExit));
      return () => cleanup.forEach((unlisten) => unlisten());
    } catch (error) {
      cleanup.forEach((unlisten) => unlisten());
      throw normalizeError(error);
    }
  },
};

export type Bridge = typeof bridge;
