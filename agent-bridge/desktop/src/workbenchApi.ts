// Local macOS workbench operations bridged through Tauri's `managed_call`.
// Provides Git status/diff/checkout/commit, project file indexing/preview,
// external editor launching, and local interactive terminal sessions.

import { invoke, isTauri } from "@tauri-apps/api/core";

export interface GitChangedFile {
  path: string;
  status: "modified" | "added" | "deleted" | "renamed" | "untracked" | string;
  insertions: number;
  deletions: number;
}

export interface GitStatusInfo {
  is_git_repo: boolean;
  current_branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  insertions: number;
  deletions: number;
  files: GitChangedFile[];
}

export interface GitDiffOutput {
  diff: string;
  truncated: boolean;
}

export interface GitCommitResult {
  summary: string;
  pushed: boolean;
}

export interface WorkspaceFileContent {
  path: string;
  content: string;
  truncated: boolean;
}

export interface TerminalExit {
  code: number | null;
  signal: string | null;
  error: string | null;
}

export interface TerminalRead {
  cursor: string;
  bytes: number[];
  truncated: boolean;
  exit: TerminalExit | null;
}

export interface PreparedWorktree {
  path: string;
  branch: string | null;
  is_worktree: boolean;
}

export type ExternalEditor = "cursor" | "vscode" | "finder" | "terminal" | "iterm";

export interface WorkbenchApi {
  gitStatus: (path: string) => Promise<GitStatusInfo>;
  gitDiff: (path: string, file?: string) => Promise<GitDiffOutput>;
  gitCheckout: (path: string, branch: string) => Promise<{
    is_git_repo: boolean;
    repo_root: string | null;
    current_branch: string | null;
    branches: string[];
  }>;
  gitCommit: (
    path: string,
    message: string,
    push: boolean,
  ) => Promise<GitCommitResult>;
  gitDiscard: (path: string, file: string) => Promise<void>;
  prepareWorktree: (path: string, branch?: string | null) => Promise<PreparedWorktree>;
  listFiles: (path: string, query?: string, limit?: number) => Promise<string[]>;
  readFile: (path: string, file: string) => Promise<WorkspaceFileContent>;
  openInEditor: (path: string, editor: ExternalEditor) => Promise<void>;
  openExternalUrl: (url: string) => Promise<void>;
  openNewWorkspaceWindow: (
    deviceId?: string | null,
    projectId?: string | null,
    threadId?: string | null,
  ) => Promise<void>;
  openTerminal: (
    projectId: string,
    cols: number,
    rows: number,
    script?: string,
  ) => Promise<{ id: string; cwd: string }>;
  readTerminal: (id: string, cursor: string) => Promise<TerminalRead>;
  writeTerminal: (id: string, data: string) => Promise<void>;
  resizeTerminal: (id: string, cols: number, rows: number) => Promise<void>;
  closeTerminal: (id: string) => Promise<void>;
}

async function managed<T>(operation: string, request: Record<string, unknown>): Promise<T> {
  return invoke<T>("managed_call", { operation, request });
}

function terminal<T>(command: string, args: Record<string, unknown>): Promise<T> {
  return isTauri()
    ? invoke<T>(`workspace_terminal_${command}`, args)
    : Promise.reject({
        code: "unavailable",
        message: "交互式终端仅在 ArcLink 桌面应用中可用。",
      });
}

export const localWorkbenchApi: WorkbenchApi = {
  gitStatus: (path) =>
    isTauri()
      ? managed<GitStatusInfo>("git.status", { path })
      : Promise.resolve({
          is_git_repo: true,
          current_branch: "main",
          upstream: "origin/main",
          ahead: 0,
          behind: 0,
          insertions: 0,
          deletions: 0,
          files: [],
        }),
  gitDiff: (path, file) =>
    isTauri()
      ? managed<GitDiffOutput>("git.diff", { path, file: file ?? null })
      : Promise.resolve({ diff: "", truncated: false }),
  gitCheckout: (path, branch) =>
    isTauri()
      ? managed("git.checkout", { path, branch })
      : Promise.resolve({
          is_git_repo: true,
          repo_root: path,
          current_branch: branch,
          branches: [branch],
        }),
  gitCommit: (path, message, push) =>
    isTauri()
      ? managed<GitCommitResult>("git.commit", { path, message, push })
      : Promise.resolve({ summary: `Preview commit: ${message}`, pushed: push }),
  gitDiscard: (path, file) =>
    isTauri()
      ? managed<void>("git.discard", { path, file })
      : Promise.resolve(),
  prepareWorktree: (path, branch) =>
    isTauri()
      ? managed<PreparedWorktree>("git.worktree", { path, branch: branch ?? null })
      : Promise.resolve({
          path: `${path}-worktree`,
          branch: branch ?? "arclink/worktree",
          is_worktree: true,
        }),
  listFiles: (path, query, limit = 200) =>
    isTauri()
      ? managed<string[]>("files.list", { path, query: query ?? null, limit })
      : Promise.resolve([]),
  readFile: (path, file) =>
    isTauri()
      ? managed<WorkspaceFileContent>("files.read", { path, file })
      : Promise.resolve({ path: file, content: "", truncated: false }),
  openInEditor: (path, editor) =>
    isTauri()
      ? managed<void>("shell.open_in_editor", { path, editor })
      : Promise.resolve(),
  openExternalUrl: (url) =>
    isTauri()
      ? managed<void>("shell.open_url", { url })
      : Promise.resolve(void window.open(url, "_blank", "noopener,noreferrer")),
  openNewWorkspaceWindow: (deviceId, projectId, threadId) =>
    isTauri()
      ? invoke<void>("open_new_workspace", {
          deviceId: deviceId ?? null,
          projectId: projectId ?? null,
          threadId: threadId ?? null,
        })
      : Promise.resolve(void window.open(window.location.href, "_blank")),
  openTerminal: (projectId, cols, rows, script) =>
    terminal("open", { projectId, cols, rows, script: script ?? null }),
  readTerminal: (id, cursor) => terminal("read", { id, cursor }),
  writeTerminal: (id, data) => terminal("write", { id, data }),
  resizeTerminal: (id, cols, rows) => terminal("resize", { id, cols, rows }),
  closeTerminal: (id) => terminal("close", { id }),
};
