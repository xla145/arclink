// Tauri IPC bridge for the controller subsystem.
// Mirrors bridge.ts but calls controller_* commands for remote Mac operations.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  ControllerDevice,
  ControllerDeviceEvent,
  IoDataEvent,
  IoExitEvent,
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
  timeoutMs = 30_000,
): Promise<T> {
  if (!isTauri())
    throw {
      code: "desktop_required",
      message: "请在 ArcLink 桌面客户端中打开。",
    } satisfies BridgeError;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      invoke<T>(command, args),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject({
              code: "timeout",
              message: "操作超时，请重试。",
            } satisfies BridgeError),
          timeoutMs,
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
    call<ControllerDevice>("controller_pair", { invitation }, 190_000),
  removeDevice: (deviceId: string) =>
    call<void>("controller_remove_device", { deviceId }),
  renameDevice: (deviceId: string, name: string) =>
    call<void>("controller_rename_device", { deviceId, name }),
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
    call<unknown>("controller_list_agent_models", { deviceId, agentId }),

  // File system
  listDirectory: (deviceId: string, path: string) =>
    call<unknown>("controller_list_directory", { deviceId, path }),
  createDirectory: (deviceId: string, parent: string, name: string) =>
    call<unknown>("controller_create_directory", { deviceId, parent, name }),
  listGitBranches: (deviceId: string, path: string) =>
    call<unknown>("controller_list_git_branches", { deviceId, path }),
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
  ) =>
    call<unknown>("controller_thread_send", {
      deviceId,
      commandId,
      threadId,
      clientMessageId,
      text,
      expectedRevision,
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
    call<ControllerDevice>("controller_pair_by_code", { code }, 210_000),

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
    } catch {
      cleanup.forEach((fn) => fn());
      return () => {};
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
