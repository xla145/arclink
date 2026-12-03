// Unified workspace bridge routing "__local__" operations to the local agentd
// daemon (Bridge) and all other device IDs to the remote ControllerBridge.

import type { Bridge } from "./bridge";
import type { ControllerBridge } from "./controllerBridge";
import type { ControllerDevice } from "./controllerTypes";

export const LOCAL_DEVICE_ID = "__local__";

export function isLocalDeviceId(deviceId: string | null | undefined): boolean {
  return deviceId === LOCAL_DEVICE_ID;
}

export function makeLocalWorkspaceDevice(deviceName?: string | null): ControllerDevice {
  const cleanName = deviceName?.trim();
  return {
    device_id: LOCAL_DEVICE_ID,
    endpoint_id: LOCAL_DEVICE_ID,
    name: cleanName ? `本机 · ${cleanName}` : "本机 Mac",
    relay_url: null,
    paired_at: "",
    last_seen: null,
    state: "connected",
    path_kind: "direct",
  };
}

export function createWorkspaceBridge(
  remoteApi: ControllerBridge,
  localApi?: Bridge,
): ControllerBridge {
  if (!localApi) return remoteApi;

  return {
    ...remoteApi,
    listDirectory: (deviceId, path) =>
      isLocalDeviceId(deviceId)
        ? localApi.localListDirectory(path)
        : remoteApi.listDirectory(deviceId, path),
    createDirectory: (deviceId, parent, name) =>
      isLocalDeviceId(deviceId)
        ? localApi.localCreateDirectory(parent, name)
        : remoteApi.createDirectory(deviceId, parent, name),
    listAgentModels: (deviceId, agentId) =>
      isLocalDeviceId(deviceId)
        ? localApi.localAgentModels(agentId)
        : remoteApi.listAgentModels(deviceId, agentId),
    listGitBranches: (deviceId, path) =>
      isLocalDeviceId(deviceId)
        ? localApi.localGitBranches(path)
        : remoteApi.listGitBranches(deviceId, path),
    describeEnvironment: async (deviceId) => {
      if (!isLocalDeviceId(deviceId)) {
        return remoteApi.describeEnvironment(deviceId);
      }
      const env = await localApi.managedEnvironment();
      return {
        environment_id: env.environment_id ?? "local",
        capabilities: env.capabilities,
      };
    },
    listProjects: (deviceId) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedProjects()
        : remoteApi.listProjects(deviceId),
    createProject: (deviceId, commandId, path, name) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedCreateProject(commandId, path, name)
        : remoteApi.createProject(deviceId, commandId, path, name),
    listThreads: (deviceId, projectId) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedThreads(projectId)
        : remoteApi.listThreads(deviceId, projectId),
    createThread: (deviceId, commandId, projectId, providerId, title) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedCreateThread(commandId, projectId, title, providerId)
        : remoteApi.createThread(deviceId, commandId, projectId, providerId, title),
    threadSnapshot: (deviceId, threadId) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedSnapshot(threadId)
        : remoteApi.threadSnapshot(deviceId, threadId),
    threadWait: (deviceId, environmentId, threadId, afterSequence) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedWait(environmentId, threadId, afterSequence)
        : remoteApi.threadWait(deviceId, environmentId, threadId, afterSequence),
    threadHistory: (deviceId, threadId, beforeId) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedHistory(threadId, beforeId)
        : remoteApi.threadHistory(deviceId, threadId, beforeId),
    threadSend: (deviceId, commandId, threadId, clientMessageId, text, expectedRevision, images) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedSend(commandId, threadId, clientMessageId, text, expectedRevision, images)
        : remoteApi.threadSend(deviceId, commandId, threadId, clientMessageId, text, expectedRevision, images),
    threadInterrupt: (deviceId, commandId, threadId) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedInterrupt(commandId, threadId)
        : remoteApi.threadInterrupt(deviceId, commandId, threadId),
    threadApproval: (deviceId, commandId, threadId, approvalId, approved) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedApproval(commandId, threadId, approvalId, approved)
        : remoteApi.threadApproval(deviceId, commandId, threadId, approvalId, approved),
    threadSetProvider: (deviceId, commandId, threadId, providerId, model, expectedRevision) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedProviderSet(commandId, threadId, providerId, model, expectedRevision)
        : remoteApi.threadSetProvider(deviceId, commandId, threadId, providerId, model, expectedRevision),
    threadSetModel: (deviceId, commandId, threadId, model, expectedRevision) =>
      isLocalDeviceId(deviceId)
        ? localApi.managedModelSet(commandId, threadId, model, expectedRevision)
        : remoteApi.threadSetModel(deviceId, commandId, threadId, model, expectedRevision),
  };
}
