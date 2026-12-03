// Wire types for the controller subsystem (remote Mac control).
// These mirror the Rust `controller::commands` serialization.

export interface ControllerDevice {
  device_id: string;
  endpoint_id: string;
  name: string;
  relay_url: string | null;
  paired_at: string;
  last_seen: string | null;
  state: "idle" | "connecting" | "connected" | "disconnected" | "failed";
  path_kind: "direct" | "relay" | "unknown" | null;
  detail?: string | null;
}

export interface DeviceRelayUpdate {
  relay_url: string | null;
  relay_access_key: string | null;
  use_local_relay?: boolean;
}

export interface ControllerDeviceEvent {
  device_id: string;
  state: string;
  path_kind?: string;
  detail?: string;
}

export interface ControllerPairProgress {
  stage: "connecting" | "handshaking" | "awaiting_approval" | "done" | "failed";
}

export interface IoDataEvent {
  lease_id: string;
  data: string;
}

export interface IoExitEvent {
  lease_id: string;
  code: number | null;
}

export interface RemoteDirectoryEntry {
  name: string;
  path: string;
  is_project: boolean;
}

export interface RemoteDirectoryListing {
  path: string;
  parent: string | null;
  entries: RemoteDirectoryEntry[];
  truncated: boolean;
}

export interface AgentModel {
  id: string;
  name: string;
}

export interface GitBranchInfo {
  is_git_repo: boolean;
  repo_root: string | null;
  current_branch: string | null;
  branches: string[];
}

export interface WorkspaceFocusPayload {
  device_id: string | null;
  project_id: string | null;
  thread_id: string | null;
}

// Re-export shared managed types from types.ts for convenience.
export type {
  ManagedProject,
  ManagedThread,
  ManagedMessage,
  ManagedRun,
  ManagedApproval,
  ThreadSnapshot,
  ThreadReplay,
  ThreadHistory,
} from "./types";
