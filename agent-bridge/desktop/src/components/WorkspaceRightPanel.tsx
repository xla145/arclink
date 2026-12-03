// T3 Code-inspired Resizable Multi-Tab Right Panel for the Workspace window.
// Supports 4 integrated workbench surfaces:
// 1. Git & Changes (floating project/editor/scripts/branch/commit/worktree card + Unified/Split Diff + Discard)
// 2. Files (searchable project file tree + source preview + @mention)
// 3. Browser (embedded multi-tab preview browser with viewport presets)
// 4. Side Chat (split-screen secondary Agent thread!)

import { useCallback, useEffect, useRef, useState } from "react";
import type { ControllerBridge } from "../controllerBridge";
import type { ManagedThread } from "../types";
import {
  localWorkbenchApi,
  type ExternalEditor,
  type GitDiffOutput,
  type GitStatusInfo,
  type WorkbenchApi,
  type WorkspaceFileContent,
} from "../workbenchApi";
import { ConsoleChat } from "./ConsoleChat";
import { EmbeddedBrowserPane } from "./EmbeddedBrowserPane";
import { Icon } from "./Icons";

export type RightPanelTabId = "changes" | "files" | "browser" | "sidechat";

export interface ProjectScript {
  id: string;
  name: string;
  command: string;
}

const SCRIPTS_STORAGE_PREFIX = "arclink-project-scripts:";
const EDITOR_STORAGE_KEY = "arclink-preferred-editor";
const WIDTH_STORAGE_KEY = "arclink-right-panel-width";

const EDITOR_LABELS: Record<ExternalEditor, string> = {
  cursor: "Cursor",
  vscode: "VS Code",
  terminal: "Terminal",
  iterm: "iTerm",
  finder: "Finder",
};

function loadScripts(projectPath: string): ProjectScript[] {
  try {
    const raw = window.localStorage.getItem(SCRIPTS_STORAGE_PREFIX + projectPath);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveScripts(projectPath: string, scripts: ProjectScript[]) {
  try {
    window.localStorage.setItem(
      SCRIPTS_STORAGE_PREFIX + projectPath,
      JSON.stringify(scripts),
    );
  } catch {
    // Ignore storage errors.
  }
}

function loadPreferredEditor(): ExternalEditor {
  try {
    const raw = window.localStorage.getItem(EDITOR_STORAGE_KEY);
    if (
      raw === "cursor" ||
      raw === "vscode" ||
      raw === "terminal" ||
      raw === "iterm"
    ) {
      return raw;
    }
  } catch {
    // Ignore storage errors.
  }
  return "cursor";
}

function loadPanelWidth(): number {
  try {
    const raw = Number(window.localStorage.getItem(WIDTH_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= 260 && raw <= 760) return raw;
  } catch {
    // Ignore.
  }
  return 316;
}

function statusBadge(status: string): { letter: string; tone: string } {
  switch (status) {
    case "added":
    case "untracked":
      return { letter: status === "untracked" ? "?" : "A", tone: "added" };
    case "deleted":
      return { letter: "D", tone: "deleted" };
    case "renamed":
      return { letter: "R", tone: "renamed" };
    default:
      return { letter: "M", tone: "modified" };
  }
}

function normalizeErr(e: unknown): string {
  if (typeof e === "object" && e !== null && "message" in e && typeof e.message === "string") {
    return e.message;
  }
  return typeof e === "string" ? e : "操作失败，请重试。";
}

function DiffLines({ diff, split }: { diff: string; split: boolean }) {
  if (!diff.trim()) {
    return <p className="ws-rp-empty">暂无可显示的差异内容。</p>;
  }
  const lines = diff.split("\n");
  if (!split) {
    return (
      <pre className="ws-diff-pre">
        {lines.map((line, idx) => {
          let cls = "ctx";
          if (line.startsWith("+++") || line.startsWith("---")) cls = "meta";
          else if (line.startsWith("@@")) cls = "hunk";
          else if (line.startsWith("+")) cls = "add";
          else if (line.startsWith("-")) cls = "del";
          return (
            <div key={idx} className={`ws-diff-line ${cls}`}>
              {line || " "}
            </div>
          );
        })}
      </pre>
    );
  }
  // Simple side-by-side split view pairing deletions on left and additions on right
  const rows: Array<{ left: string; right: string; leftCls: string; rightCls: string }> = [];
  for (const line of lines) {
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")) {
      rows.push({ left: line, right: "", leftCls: "hunk", rightCls: "hunk" });
    } else if (line.startsWith("-")) {
      rows.push({ left: line, right: "", leftCls: "del", rightCls: "ctx" });
    } else if (line.startsWith("+")) {
      const prev = rows[rows.length - 1];
      if (prev && prev.leftCls === "del" && prev.right === "") {
        prev.right = line;
        prev.rightCls = "add";
      } else {
        rows.push({ left: "", right: line, leftCls: "ctx", rightCls: "add" });
      }
    } else {
      rows.push({ left: line, right: line, leftCls: "ctx", rightCls: "ctx" });
    }
  }
  return (
    <div className="ws-diff-split">
      {rows.map((r, i) => (
        <div className="ws-diff-split-row" key={i}>
          <div className={`ws-diff-line ${r.leftCls}`}>{r.left || " "}</div>
          <div className={`ws-diff-line ${r.rightCls}`}>{r.right || " "}</div>
        </div>
      ))}
    </div>
  );
}

export interface WorkspaceRightPanelProps {
  visible?: boolean;
  browserVisible?: boolean;
  deviceId: string;
  deviceName: string;
  deviceConnected: boolean;
  isLocal: boolean;
  projectPath: string | null;
  branches: string[];
  currentBranch: string | null;
  activeTab: RightPanelTabId;
  onActiveTabChange: (tab: RightPanelTabId) => void;
  onCloseOverlay?: () => void;
  workspaceApi: ControllerBridge;
  availableThreads: Array<{ thread: ManagedThread; projectName: string }>;
  activeThreadId: string | null;
  claudeSupported: boolean;
  modelsSupported: boolean;
  providerSwitchSupported: boolean;
  workbenchApi?: WorkbenchApi;
  onBranchChanged?: (branch: string) => void;
  onWorktreeCreated?: (worktreePath: string, branch: string | null) => void;
  onRunScript?: (command: string, label?: string) => void;
  onInsertMention?: (filePath: string) => void;
  onSendContextToChat?: (text: string) => void;
}

export function WorkspaceRightPanel({
  visible = true,
  browserVisible = visible,
  deviceId,
  deviceName,
  deviceConnected,
  isLocal,
  projectPath,
  branches,
  currentBranch,
  activeTab,
  onActiveTabChange,
  onCloseOverlay,
  workspaceApi,
  availableThreads,
  activeThreadId,
  claudeSupported,
  modelsSupported,
  providerSwitchSupported,
  workbenchApi = localWorkbenchApi,
  onBranchChanged,
  onWorktreeCreated,
  onRunScript,
  onInsertMention,
  onSendContextToChat,
}: WorkspaceRightPanelProps) {
  const [panelWidth, setPanelWidth] = useState<number>(loadPanelWidth);
  const [maximized, setMaximized] = useState(false);
  const draggingRef = useRef(false);
  const overlayCloseRef = useRef<HTMLButtonElement>(null);
  const isOverlay = Boolean(onCloseOverlay);

  useEffect(() => {
    if (visible) overlayCloseRef.current?.focus();
    return () => {
      if (draggingRef.current) {
        draggingRef.current = false;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }
    };
  }, [isOverlay, visible]);

  const [editor, setEditor] = useState<ExternalEditor>(loadPreferredEditor);
  const [gitStatus, setGitStatus] = useState<GitStatusInfo | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Scripts
  const [scripts, setScripts] = useState<ProjectScript[]>([]);
  const [addingScript, setAddingScript] = useState(false);
  const [scriptName, setScriptName] = useState("");
  const [scriptCmd, setScriptCmd] = useState("");

  // Commit box
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [commitBusy, setCommitBusy] = useState(false);
  const [worktreeBusy, setWorktreeBusy] = useState(false);

  // Diff viewer
  const [changesExpanded, setChangesExpanded] = useState(false);
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [diffOutput, setDiffOutput] = useState<GitDiffOutput | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [splitDiff, setSplitDiff] = useState(false);

  // File browser
  const [fileQuery, setFileQuery] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [previewFile, setPreviewFile] = useState<WorkspaceFileContent | null>(null);

  // Side chat (split-screen second thread)
  const [sideThreadId, setSideThreadId] = useState<string>("");

  // Auto-select a secondary thread if available
  useEffect(() => {
    if (sideThreadId && availableThreads.some((t) => t.thread.id === sideThreadId)) {
      return;
    }
    const candidate =
      availableThreads.find((t) => t.thread.id !== activeThreadId) ??
      availableThreads[0];
    setSideThreadId(candidate?.thread.id ?? "");
  }, [activeThreadId, availableThreads, sideThreadId]);

  // Drag-to-resize handler
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      const next = Math.min(760, Math.max(260, window.innerWidth - e.clientX));
      setPanelWidth(next);
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      try {
        window.localStorage.setItem(WIDTH_STORAGE_KEY, String(panelWidth));
      } catch {
        // Ignore.
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [panelWidth]);

  useEffect(() => {
    setScripts(projectPath ? loadScripts(projectPath) : []);
    setSelectedDiffFile(null);
    setDiffOutput(null);
    setPreviewFile(null);
    setCommitOpen(false);
    setActionError(null);
    setActionNotice(null);
  }, [projectPath]);

  const refreshGit = useCallback(async () => {
    if (!isLocal || !projectPath) {
      setGitStatus(null);
      return;
    }
    setGitLoading(true);
    try {
      const info = await workbenchApi.gitStatus(projectPath);
      setGitStatus(info);
    } catch {
      setGitStatus(null);
    } finally {
      setGitLoading(false);
    }
  }, [isLocal, projectPath, workbenchApi]);

  useEffect(() => {
    void refreshGit();
    if (!isLocal || !projectPath) return;
    const timer = setInterval(() => void refreshGit(), 8000);
    return () => clearInterval(timer);
  }, [isLocal, projectPath, refreshGit]);

  const loadFiles = useCallback(async () => {
    if (!isLocal || !projectPath) {
      setFiles([]);
      return;
    }
    setFilesLoading(true);
    try {
      const list = await workbenchApi.listFiles(projectPath, fileQuery, 160);
      setFiles(list);
    } catch {
      setFiles([]);
    } finally {
      setFilesLoading(false);
    }
  }, [fileQuery, isLocal, projectPath, workbenchApi]);

  useEffect(() => {
    if (activeTab === "files") {
      void loadFiles();
    }
  }, [activeTab, loadFiles]);

  const openDiffForFile = useCallback(
    async (filePath: string) => {
      if (!projectPath) return;
      if (selectedDiffFile === filePath) {
        setSelectedDiffFile(null);
        setDiffOutput(null);
        return;
      }
      setSelectedDiffFile(filePath);
      setDiffLoading(true);
      try {
        const res = await workbenchApi.gitDiff(projectPath, filePath);
        setDiffOutput(res);
      } catch (e) {
        setDiffOutput({ diff: `读取 Diff 失败：${normalizeErr(e)}`, truncated: false });
      } finally {
        setDiffLoading(false);
      }
    },
    [projectPath, selectedDiffFile, workbenchApi],
  );

  const handleDiscardFile = async (filePath: string) => {
    if (!projectPath || !isLocal) return;
    setActionError(null);
    setActionNotice(null);
    try {
      await workbenchApi.gitDiscard(projectPath, filePath);
      if (selectedDiffFile === filePath) {
        setSelectedDiffFile(null);
        setDiffOutput(null);
      }
      setActionNotice(`已还原 ${filePath}`);
      void refreshGit();
    } catch (e) {
      setActionError(normalizeErr(e));
    }
  };

  const handleCreateWorktree = async () => {
    if (!projectPath || !isLocal || worktreeBusy) return;
    setWorktreeBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const wt = await workbenchApi.prepareWorktree(
        projectPath,
        gitStatus?.current_branch ?? currentBranch,
      );
      setActionNotice(`已创建 Worktree：${wt.branch ?? wt.path}`);
      onWorktreeCreated?.(wt.path, wt.branch);
    } catch (e) {
      setActionError(normalizeErr(e));
    } finally {
      setWorktreeBusy(false);
    }
  };

  const openFilePreview = useCallback(
    async (filePath: string) => {
      if (!projectPath) return;
      if (previewFile?.path === filePath) {
        setPreviewFile(null);
        return;
      }
      try {
        const res = await workbenchApi.readFile(projectPath, filePath);
        setPreviewFile(res);
      } catch (e) {
        setActionError(normalizeErr(e));
      }
    },
    [previewFile?.path, projectPath, workbenchApi],
  );

  const handleOpenEditor = async (target: ExternalEditor) => {
    if (!projectPath || !isLocal) return;
    setActionError(null);
    try {
      await workbenchApi.openInEditor(projectPath, target);
    } catch (e) {
      setActionError(normalizeErr(e));
    }
  };

  const handleCheckout = async (branch: string) => {
    if (!projectPath || !isLocal || !branch) return;
    setActionError(null);
    setActionNotice(null);
    try {
      const info = await workbenchApi.gitCheckout(projectPath, branch);
      if (info.current_branch) {
        onBranchChanged?.(info.current_branch);
      }
      setActionNotice(`已切换到分支 ${branch}`);
      void refreshGit();
    } catch (e) {
      setActionError(normalizeErr(e));
    }
  };

  const handleCommit = async (push: boolean) => {
    if (!projectPath || !isLocal || !commitMsg.trim() || commitBusy) return;
    setCommitBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await workbenchApi.gitCommit(projectPath, commitMsg.trim(), push);
      setCommitMsg("");
      setCommitOpen(false);
      setActionNotice(res.pushed ? "已提交并推送到远端" : "已本地提交");
      void refreshGit();
    } catch (e) {
      setActionError(normalizeErr(e));
    } finally {
      setCommitBusy(false);
    }
  };

  const handleAddScript = () => {
    if (!projectPath || !scriptName.trim() || !scriptCmd.trim()) return;
    const next: ProjectScript[] = [
      ...scripts,
      {
        id: crypto.randomUUID(),
        name: scriptName.trim(),
        command: scriptCmd.trim(),
      },
    ];
    setScripts(next);
    saveScripts(projectPath, next);
    setScriptName("");
    setScriptCmd("");
    setAddingScript(false);
  };

  const handleDeleteScript = (id: string) => {
    if (!projectPath) return;
    const next = scripts.filter((s) => s.id !== id);
    setScripts(next);
    saveScripts(projectPath, next);
  };

  const activeBranch = gitStatus?.current_branch ?? currentBranch;
  const branchOptions = Array.from(
    new Set([...(activeBranch ? [activeBranch] : []), ...branches]),
  );

  const isFloatingCardMode =
    !isOverlay && activeTab === "changes" && !changesExpanded && !maximized;

  return (
    <aside
      className={`ws-right-panel${isFloatingCardMode ? " floating" : " docked"}${maximized ? " maximized" : ""}`}
      style={!visible ? { display: "none" } : maximized ? undefined : { width: `${panelWidth}px` }}
      hidden={!visible}
      aria-label="右侧多标签工作台"
    >
      {/* Drag Resize Handle */}
      {!isOverlay && !maximized && (
        <div
          className="ws-rp-resizer"
          role="separator"
          aria-orientation="vertical"
          title="拖动调整右侧面板宽度"
          onMouseDown={() => {
            draggingRef.current = true;
            document.body.style.cursor = "col-resize";
            document.body.style.userSelect = "none";
          }}
        />
      )}

      {/* Show top view-switcher bar only when inside expanded tool views (Files / Browser / SideChat / Diff) */}
      {!isFloatingCardMode && (
        <div className="ws-rp-header">
          <div className="ws-rp-tabs ws-rp-tabs-4" role="group" aria-label="右侧工作台视图">
            {(
              [
                ["changes", "Git", gitStatus?.files.length ?? 0],
                ["files", "文件", 0],
                ["browser", "浏览器", 0],
                ["sidechat", "分屏", 0],
              ] as const
            ).map(([id, label, count]) => (
              <button
                key={id}
                type="button"
                aria-pressed={activeTab === id}
                className={`ws-rp-tab${activeTab === id ? " active" : ""}`}
                onClick={() => {
                  onActiveTabChange(id);
                  if (id === "changes") setChangesExpanded(false);
                }}
              >
                <span>{label}</span>
                {count > 0 && <span className="ws-rp-tab-badge">{count}</span>}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ws-icon-btn sm"
            title={maximized ? "还原右侧面板" : "宽屏展开右侧面板"}
            aria-label={maximized ? "还原右侧面板" : "展开右侧面板"}
            onClick={() => setMaximized((v) => !v)}
          >
            <Icon name={maximized ? "sidebar" : "external"} size={12} />
          </button>
          {onCloseOverlay && (
            <button
              ref={overlayCloseRef}
              type="button"
              className="ws-icon-btn sm"
              aria-label="关闭右侧工具"
              title="关闭右侧工具 (Esc)"
              onClick={onCloseOverlay}
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
      )}

      {/* TAB 1: Git / Overview / Diff */}
      {activeTab === "changes" && (
        <div className="ws-rp-scroll">
          <div className="ws-rp-card">
            <div className="ws-rp-row">
              <div className="ws-rp-row-left">
                <Icon name="laptop" size={14} />
                <span className="ws-rp-host" title={projectPath ?? deviceName}>
                  {deviceName}
                </span>
              </div>
              {isLocal && projectPath && (
                <button
                  type="button"
                  className="ws-icon-btn sm"
                  title="在 Finder 中打开项目文件夹"
                  aria-label="在 Finder 中打开"
                  onClick={() => void handleOpenEditor("finder")}
                >
                  <Icon name="folder" size={13} />
                </button>
              )}
            </div>

            {isLocal && projectPath && (
              <div className="ws-rp-row">
                <button
                  type="button"
                  className="ws-rp-action-btn"
                  onClick={() => void handleOpenEditor(editor)}
                >
                  <Icon name="external" size={13} />
                  <span>在 {EDITOR_LABELS[editor]} 中打开</span>
                </button>
                <select
                  className="ws-rp-inline-select"
                  aria-label="选择外部编辑器"
                  value={editor}
                  onChange={(e) => {
                    const next = e.target.value as ExternalEditor;
                    setEditor(next);
                    try {
                      window.localStorage.setItem(EDITOR_STORAGE_KEY, next);
                    } catch {
                      // Ignore.
                    }
                  }}
                >
                  <option value="cursor">Cursor</option>
                  <option value="vscode">VS Code</option>
                  <option value="terminal">Terminal</option>
                  <option value="iterm">iTerm</option>
                </select>
              </div>
            )}

            {/* Project Scripts */}
            {isLocal && projectPath && (
              <div className="ws-rp-scripts">
                {scripts.map((s) => (
                  <div className="ws-rp-script-item" key={s.id}>
                    <button
                      type="button"
                      className="ws-rp-action-btn"
                      title={s.command}
                      onClick={() => onRunScript?.(s.command, s.name)}
                    >
                      <Icon name="terminal" size={12} />
                      <span>{s.name}</span>
                    </button>
                    <button
                      type="button"
                      className="ws-icon-btn xs"
                      aria-label={`删除脚本 ${s.name}`}
                      onClick={() => handleDeleteScript(s.id)}
                    >
                      <Icon name="close" size={10} />
                    </button>
                  </div>
                ))}
                {addingScript ? (
                  <div className="ws-rp-inline-form">
                    <input
                      className="ws-rp-input"
                      placeholder="脚本名称（如 启动开发）"
                      value={scriptName}
                      onChange={(e) => setScriptName(e.target.value)}
                    />
                    <input
                      className="ws-rp-input mono"
                      placeholder="命令（如 pnpm dev）"
                      value={scriptCmd}
                      onChange={(e) => setScriptCmd(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleAddScript();
                      }}
                    />
                    <div className="ws-rp-form-actions">
                      <button
                        type="button"
                        className="button secondary compact"
                        onClick={() => setAddingScript(false)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="button primary compact"
                        disabled={!scriptName.trim() || !scriptCmd.trim()}
                        onClick={handleAddScript}
                      >
                        保存
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="ws-rp-action-btn muted"
                    onClick={() => setAddingScript(true)}
                  >
                    <Icon name="plus" size={13} />
                    <span>添加项目脚本</span>
                  </button>
                )}
              </div>
            )}

            {/* Git Section */}
            {isLocal && projectPath && gitStatus?.is_git_repo && (
              <>
                <div className="ws-rp-divider" />

                <div className="ws-rp-row">
                  <div className="ws-rp-row-left">
                    <Icon name="branch" size={13} />
                    {branchOptions.length > 1 ? (
                      <select
                        className="ws-rp-branch-select"
                        aria-label="切换 Git 分支"
                        value={activeBranch ?? ""}
                        onChange={(e) => void handleCheckout(e.target.value)}
                      >
                        {branchOptions.map((b) => (
                          <option key={b} value={b}>
                            {b}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="ws-rp-branch-name">
                        {activeBranch ?? "HEAD"}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="ws-icon-btn sm"
                    aria-label="创建隔离 Worktree"
                    title="基于当前分支创建隔离 Git Worktree 并添加为项目"
                    disabled={worktreeBusy}
                    onClick={() => void handleCreateWorktree()}
                  >
                    <Icon name="plus" size={12} />
                  </button>
                  <button
                    type="button"
                    className="ws-icon-btn sm"
                    aria-label="刷新 Git 状态"
                    title="刷新 Git 状态"
                    onClick={() => void refreshGit()}
                  >
                    <Icon name="refresh" size={12} />
                  </button>
                </div>

                <div className="ws-rp-row">
                  <button
                    type="button"
                    className="ws-rp-action-btn"
                    onClick={() => setCommitOpen((v) => !v)}
                  >
                    <Icon name="send" size={12} />
                    <span>提交并推送</span>
                  </button>
                  {gitStatus.ahead > 0 && (
                    <span className="ws-rp-pill">↑{gitStatus.ahead}</span>
                  )}
                </div>

                {commitOpen && (
                  <div className="ws-rp-inline-form">
                    <textarea
                      className="ws-rp-textarea"
                      rows={2}
                      placeholder="输入提交说明（Commit message）…"
                      value={commitMsg}
                      onChange={(e) => setCommitMsg(e.target.value)}
                    />
                    <div className="ws-rp-form-actions">
                      <button
                        type="button"
                        className="button secondary compact"
                        disabled={commitBusy || !commitMsg.trim()}
                        onClick={() => void handleCommit(false)}
                      >
                        仅提交
                      </button>
                      <button
                        type="button"
                        className="button primary compact"
                        disabled={commitBusy || !commitMsg.trim()}
                        onClick={() => void handleCommit(true)}
                      >
                        {commitBusy ? "提交中…" : "提交并推送"}
                      </button>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  className="ws-rp-row ws-rp-stats-row ws-rp-stats-btn"
                  title="点击展开或收起改动文件与 Diff"
                  onClick={() => setChangesExpanded((v) => !v)}
                >
                  <div className="ws-rp-row-left">
                    <Icon name="edit" size={13} />
                    <span>改动</span>
                    {gitStatus.upstream && (
                      <span className="ws-rp-upstream" title={gitStatus.upstream}>
                        对比 {gitStatus.upstream}
                      </span>
                    )}
                  </div>
                  <div className="ws-rp-diff-nums">
                    <span className="add">+{gitStatus.insertions}</span>
                    <span className="del">-{gitStatus.deletions}</span>
                  </div>
                </button>
              </>
            )}

            {!isLocal && (
              <p className="ws-rp-empty">
                远程 Mac 模式下可使用「浏览器」与「分屏」Tab；本机项目额外支持 Git / Diff / 编辑器 / 文件预览。
              </p>
            )}

            {actionError && (
              <div className="ws-rp-alert error" role="alert">
                {actionError}
              </div>
            )}
            {actionNotice && <div className="ws-rp-alert ok">{actionNotice}</div>}
          </div>

          {isFloatingCardMode && (
            <div className="ws-rp-quick-links">
              <button
                type="button"
                className="ws-rp-quick-link"
                onClick={() => onActiveTabChange("files")}
              >
                文件
              </button>
              <span className="ws-rp-quick-dot">·</span>
              <button
                type="button"
                className="ws-rp-quick-link"
                onClick={() => onActiveTabChange("browser")}
              >
                浏览器
              </button>
              <span className="ws-rp-quick-dot">·</span>
              <button
                type="button"
                className="ws-rp-quick-link"
                onClick={() => onActiveTabChange("sidechat")}
              >
                分屏对话
              </button>
            </div>
          )}

          {changesExpanded && isLocal && projectPath && gitStatus?.is_git_repo && (
            <div className="ws-rp-changes-section">
              {gitStatus.files.length > 0 && (
                <div className="ws-rp-subbar">
                  <span className="subtle">改动文件 ({gitStatus.files.length})</span>
                  <button
                    type="button"
                    className="ws-icon-btn sm"
                    onClick={() => setSplitDiff((v) => !v)}
                    title="切换 Unified / Split Diff 视图"
                  >
                    {splitDiff ? "单栏" : "双栏"}
                  </button>
                </div>
              )}
              {gitLoading && !gitStatus ? (
                <p className="ws-rp-empty">正在读取 Git 改动…</p>
              ) : gitStatus.files.length === 0 ? (
                <p className="ws-rp-empty">工作区干净，暂无未提交改动。</p>
              ) : (
                <div className="ws-rp-file-list">
                  {gitStatus.files.map((f) => {
                    const badge = statusBadge(f.status);
                    const isSelected = selectedDiffFile === f.path;
                    return (
                      <div key={f.path} className="ws-rp-file-group">
                        <div
                          className={`ws-rp-file-row${isSelected ? " active" : ""}`}
                        >
                          <button
                            type="button"
                            className="ws-rp-file-btn"
                            title={f.path}
                            onClick={() => void openDiffForFile(f.path)}
                          >
                            <span className={`ws-git-badge ${badge.tone}`}>
                              {badge.letter}
                            </span>
                            <span className="ws-rp-file-path">{f.path}</span>
                          </button>
                          <span className="ws-rp-file-delta">
                            {f.insertions > 0 && (
                              <span className="add">+{f.insertions}</span>
                            )}
                            {f.deletions > 0 && (
                              <span className="del">-{f.deletions}</span>
                            )}
                          </span>
                          {onInsertMention && (
                            <button
                              type="button"
                              className="ws-rp-mention-btn"
                              title={`在对话中引用 @${f.path}`}
                              onClick={() => onInsertMention(f.path)}
                            >
                              @
                            </button>
                          )}
                          <button
                            type="button"
                            className="ws-rp-mention-btn danger"
                            title={`还原 ${f.path} 的未提交改动`}
                            onClick={() => void handleDiscardFile(f.path)}
                          >
                            ↺
                          </button>
                        </div>
                        {isSelected && (
                          <div className="ws-rp-diff-box">
                            {diffLoading ? (
                              <p className="ws-rp-empty">加载差异中…</p>
                            ) : (
                              <>
                                <DiffLines
                                  diff={diffOutput?.diff ?? ""}
                                  split={splitDiff}
                                />
                                {diffOutput?.truncated && (
                                  <p className="ws-rp-empty">
                                    内容较长，仅展示前 160 KB。
                                  </p>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Files */}
      {activeTab === "files" && (
        <div className="ws-rp-scroll">
          {!isLocal || !projectPath ? (
            <p className="ws-rp-empty">仅本机项目支持文件浏览器与源码预览。</p>
          ) : (
            <>
              <div className="ws-rp-search-wrap">
                <Icon name="search" size={12} />
                <input
                  className="ws-rp-search"
                  placeholder="搜索项目文件…"
                  value={fileQuery}
                  onChange={(e) => setFileQuery(e.target.value)}
                />
              </div>
              {filesLoading && files.length === 0 ? (
                <p className="ws-rp-empty">加载文件列表…</p>
              ) : files.length === 0 ? (
                <p className="ws-rp-empty">没有匹配的文件。</p>
              ) : (
                <div className="ws-rp-file-list">
                  {files.map((fp) => {
                    const isOpen = previewFile?.path === fp;
                    return (
                      <div key={fp} className="ws-rp-file-group">
                        <div className={`ws-rp-file-row${isOpen ? " active" : ""}`}>
                          <button
                            type="button"
                            className="ws-rp-file-btn"
                            title={fp}
                            onClick={() => void openFilePreview(fp)}
                          >
                            <Icon name="eye" size={11} />
                            <span className="ws-rp-file-path">{fp}</span>
                          </button>
                          {onInsertMention && (
                            <button
                              type="button"
                              className="ws-rp-mention-btn"
                              title={`在对话中引用 @${fp}`}
                              onClick={() => onInsertMention(fp)}
                            >
                              @
                            </button>
                          )}
                        </div>
                        {isOpen && previewFile && (
                          <div className="ws-rp-diff-box">
                            <pre className="ws-file-preview-pre">
                              {previewFile.content}
                            </pre>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 3: Embedded Browser */}
      <div style={{ display: activeTab === "browser" ? "contents" : "none" }}>
        <EmbeddedBrowserPane
          visible={browserVisible && activeTab === "browser"}
          workbenchApi={workbenchApi}
          onSendContextToChat={onSendContextToChat}
        />
      </div>

      {/* TAB 4: Side Chat (Split-Screen Second Thread) */}
      {activeTab === "sidechat" && (
        <div className="ws-sidechat-pane">
          <div className="ws-sidechat-bar">
            <select
              className="ws-sidechat-select"
              aria-label="选择分屏对话"
              value={sideThreadId}
              onChange={(e) => setSideThreadId(e.target.value)}
            >
              {availableThreads.length === 0 ? (
                <option value="">暂无可用对话</option>
              ) : (
                availableThreads.map(({ thread, projectName }) => (
                  <option key={thread.id} value={thread.id}>
                    {projectName} / {thread.title}
                  </option>
                ))
              )}
            </select>
          </div>
          {sideThreadId ? (
            <div className="ws-sidechat-body">
              <ConsoleChat
                api={workspaceApi}
                deviceId={deviceId}
                threadId={sideThreadId}
                deviceConnected={deviceConnected}
                active={visible && activeTab === "sidechat"}
                deviceName={deviceName}
                isLocal={isLocal}
                claudeSupported={claudeSupported}
                modelsSupported={modelsSupported}
                providerSwitchSupported={providerSwitchSupported}
                hideHeaderChrome
              />
            </div>
          ) : (
            <p className="ws-rp-empty">
              在左侧新建或展开项目对话后，即可在这里双对话分屏并行协作。
            </p>
          )}
        </div>
      )}
    </aside>
  );
}
