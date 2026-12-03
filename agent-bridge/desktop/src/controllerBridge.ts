// Tauri IPC bridge for the controller subsystem.
// Mirrors bridge.ts but calls controller_* commands for remote Mac operations.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  AgentModel,
  ControllerDevice,
  ControllerDeviceEvent,
  DeviceRelayUpdate,
  GitBranchInfo,
  IoDataEvent,
  IoExitEvent,
  RemoteDirectoryListing,
  WorkspaceFocusPayload,
} from "./controllerTypes";
import type {
  ManagedProject,
  ManagedThread,
  ThreadSnapshot,
  ThreadReplay,
  ThreadHistory,
} from "./types";
import type { BridgeError } from "./types";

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

async function call<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!isTauri())
    throw {
      code: "desktop_required",
      message: "请在 ArcLink 桌面客户端中打开。",
    } satisfies BridgeError;
  const readOnly = command.startsWith("controller_list_") || [
    "controller_system_info", "controller_describe_environment", "controller_thread_snapshot",
    "controller_thread_wait", "controller_thread_history",
  ].includes(command);
  // Native pairing may spend 40s connecting + 130s waiting for approval.
  // A wait RPC also includes stream negotiation before its 30s server budget.
  const timeout = command === "controller_pair_by_code" ? 210_000
    : command === "controller_pair" ? 190_000
      : command === "controller_thread_wait" ? 60_000 : 30_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      invoke<T>(command, args),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject({
              code: readOnly ? "timeout" : "outcome_unknown",
              message: readOnly ? "读取远程状态超时，请等待重新同步。" : "操作超时，结果尚未确认。请先刷新状态，不要重复提交。",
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

export const controllerBridge = {
  // Device management
  listDevices: () => call<ControllerDevice[]>("controller_list_devices"),
  pair: (invitation: string) =>
    call<ControllerDevice>("controller_pair", { invitation }),
  removeDevice: (deviceId: string) =>
    call<void>("controller_remove_device", { deviceId }),
  renameDevice: (deviceId: string, name: string) =>
    call<void>("controller_rename_device", { deviceId, name }),
  updateDeviceRelay: (deviceId: string, update: DeviceRelayUpdate) =>
    call<ControllerDevice>("controller_update_device_relay", {
      deviceId,
      update,
    }),
  connect: (deviceId: string) =>
    call<void>("controller_connect", { deviceId }),
  disconnect: (deviceId: string) =>
    call<void>("controller_disconnect", { deviceId }),

  // Remote system info
  systemInfo: (deviceId: string) =>
    call<unknown>("controller_system_info", { deviceId }),
  listAgents: (deviceId: string) =>
    call<unknown>("controller_list_agents", { deviceId }),
  listAgentProjects: (deviceId: string, agentId: string) =>
    call<unknown>("controller_list_agent_projects", { deviceId, agentId }),
  listAgentModels: (deviceId: string, agentId: string) =>
    call<AgentModel[]>("controller_list_agent_models", { deviceId, agentId }),

  // File system
  listDirectory: (deviceId: string, path: string) =>
    call<RemoteDirectoryListing>("controller_list_directory", {
      deviceId,
      path,
    }),
  createDirectory: (deviceId: string, parent: string, name: string) =>
    call<RemoteDirectoryListing>("controller_create_directory", {
      deviceId,
      parent,
      name,
    }),
  listGitBranches: (deviceId: string, path: string) =>
    call<GitBranchInfo>("controller_list_git_branches", { deviceId, path }),
  prepareWorkspace: (
    deviceId: string,
    path: string,
    mode: string,
    branch?: string,
  ) =>
    call<unknown>("controller_prepare_workspace", {
      deviceId,
      path,
      mode,
      branch: branch ?? null,
    }),

  // Environment
  describeEnvironment: (deviceId: string) =>
    call<{ environment_id: string; capabilities: string[] }>(
      "controller_describe_environment",
      { deviceId },
    ),

  // Managed projects & threads
  listProjects: (deviceId: string) =>
    call<ManagedProject[]>("controller_list_projects", { deviceId }),
  createProject: (
    deviceId: string,
    commandId: string,
    path: string,
    name: string,
  ) =>
    call<ManagedProject>("controller_create_project", {
      deviceId,
      commandId,
      path,
      name,
    }),
  listThreads: (deviceId: string, projectId: string) =>
    call<ManagedThread[]>("controller_list_threads", { deviceId, projectId }),
  createThread: (
    deviceId: string,
    commandId: string,
    projectId: string,
    providerId: string,
    title: string,
  ) =>
    call<ManagedThread>("controller_create_thread", {
      deviceId,
      commandId,
      projectId,
      providerId,
      title,
    }),
  threadSnapshot: (deviceId: string, threadId: string) =>
    call<ThreadSnapshot>("controller_thread_snapshot", { deviceId, threadId }),
  threadWait: (
    deviceId: string,
    environmentId: string,
    threadId: string,
    afterSequence: string,
  ) =>
    call<ThreadReplay>("controller_thread_wait", {
      deviceId,
      environmentId,
      threadId,
      afterSequence,
    }),
  threadHistory: (
    deviceId: string,
    threadId: string,
    beforeId: string | null,
  ) =>
    call<ThreadHistory>("controller_thread_history", {
      deviceId,
      threadId,
      beforeId,
    }),
  threadSend: (
    deviceId: string,
    commandId: string,
    threadId: string,
    clientMessageId: string,
    text: string,
    expectedRevision: string,
    images?: string[],
  ) =>
    call<unknown>("controller_thread_send", {
      deviceId,
      commandId,
      threadId,
      clientMessageId,
      text,
      expectedRevision,
      ...(images?.length ? { images } : {}),
    }),
  threadInterrupt: (deviceId: string, commandId: string, threadId: string) =>
    call<unknown>("controller_thread_interrupt", {
      deviceId,
      commandId,
      threadId,
    }),
  threadApproval: (
    deviceId: string,
    commandId: string,
    threadId: string,
    approvalId: string,
    approved: boolean,
  ) =>
    call<unknown>("controller_thread_approval", {
      deviceId,
      commandId,
      threadId,
      approvalId,
      approved,
    }),
  threadSetProvider: (
    deviceId: string,
    commandId: string,
    threadId: string,
    providerId: string,
    model: string | null,
    expectedRevision: string,
  ) =>
    call<ManagedThread>("controller_thread_set_provider", {
      deviceId,
      commandId,
      threadId,
      providerId,
      model,
      expectedRevision,
    }),
  threadSetModel: (
    deviceId: string,
    commandId: string,
    threadId: string,
    model: string | null,
    expectedRevision: string,
  ) =>
    call<ManagedThread>("controller_thread_set_model", {
      deviceId,
      commandId,
      threadId,
      model,
      expectedRevision,
    }),

  // Processes
  listProcesses: (deviceId: string) =>
    call<unknown>("controller_list_processes", { deviceId }),
  startProcess: (deviceId: string, agentId: string, cwd: string) =>
    call<unknown>("controller_start_process", { deviceId, agentId, cwd }),
  stopProcess: (deviceId: string, processId: string, generation: string) =>
    call<unknown>("controller_stop_process", {
      deviceId,
      processId,
      generation,
    }),

  // Terminal IO
  attachIo: (deviceId: string, processId: string, generation: string) =>
    call<string>("controller_attach_io", { deviceId, processId, generation }),
  writeStdin: (leaseId: string, data: string) =>
    call<void>("controller_write_stdin", { leaseId, data }),
  detachIo: (leaseId: string) =>
    call<void>("controller_detach_io", { leaseId }),

  // Short-code pairing
  pairByCode: (code: string) =>
    call<ControllerDevice>("controller_pair_by_code", { code }),

  // Standalone workspace main window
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

  subscribeWorkspaceFocus: async (
    onFocus: (payload: WorkspaceFocusPayload) => void,
  ) => {
    if (!isTauri()) return () => {};
    try {
      const unlisten = await listen<WorkspaceFocusPayload>(
        "workspace-focus",
        (event) => onFocus(event.payload),
      );
      return () => unlisten();
    } catch {
      return () => {};
    }
  },

  // Event subscriptions
  subscribe: async (
    onDeviceState: (event: ControllerDeviceEvent) => void,
  ) => {
    if (!isTauri()) return () => {};
    const cleanup: Array<() => void> = [];
    try {
      cleanup.push(
        await listen<ControllerDeviceEvent>(
          "controller-device-state",
          (event) => onDeviceState(event.payload),
        ),
      );
      return () => cleanup.forEach((fn) => fn());
    } catch (cause) {
      cleanup.forEach((fn) => fn());
      throw normalizeError(cause);
    }
  },

  subscribeIo: async (
    onStdout: (event: IoDataEvent) => void,
    onStderr: (event: IoDataEvent) => void,
    onExit: (event: IoExitEvent) => void,
  ) => {
    if (!isTauri()) return () => {};
    const cleanup: Array<() => void> = [];
    try {
      cleanup.push(
        await listen<IoDataEvent>("controller-io-stdout", (e) =>
          onStdout(e.payload),
        ),
      );
      cleanup.push(
        await listen<IoDataEvent>("controller-io-stderr", (e) =>
          onStderr(e.payload),
        ),
      );
      cleanup.push(
        await listen<IoExitEvent>("controller-io-exit", (e) =>
          onExit(e.payload),
        ),
      );
      return () => cleanup.forEach((fn) => fn());
    } catch {
      cleanup.forEach((fn) => fn());
      return () => {};
    }
  },
};

export type ControllerBridge = typeof controllerBridge;
