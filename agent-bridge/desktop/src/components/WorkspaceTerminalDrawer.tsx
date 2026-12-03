import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { localWorkbenchApi, type WorkbenchApi } from "../workbenchApi";
import { Icon } from "./Icons";
import type { TerminalView } from "./TerminalSessionPane";
import "./WorkspaceTerminalDrawer.css";

const MAX_TABS = 8;
const TerminalSessionPane = lazy(async () => ({
  default: (await import("./TerminalSessionPane")).TerminalSessionPane,
}));

interface TerminalTab {
  id: string;
  title: string;
  generation: number;
  script?: string;
}

interface TerminalRunRequest {
  seq: number;
  projectId: string;
  command: string;
  label?: string;
}

export interface WorkspaceTerminalDrawerProps {
  cwd: string | null;
  projectId: string | null;
  isLocal: boolean;
  workbenchApi?: WorkbenchApi;
  runRequest?: TerminalRunRequest | null;
  onRunRequestConsumed?: (seq: number) => void;
  onSendOutputToChat?: (text: string) => void;
  onClose: () => void;
}

export function WorkspaceTerminalDrawer({
  cwd,
  projectId,
  isLocal,
  workbenchApi = localWorkbenchApi,
  runRequest,
  onRunRequestConsumed,
  onSendOutputToChat,
  onClose,
}: WorkspaceTerminalDrawerProps) {
  useEffect(() => {
    if (runRequest && (!isLocal || runRequest.projectId !== projectId)) {
      onRunRequestConsumed?.(runRequest.seq);
    }
  }, [isLocal, onRunRequestConsumed, projectId, runRequest]);

  return (
    <section className="ws-terminal-drawer" aria-label="集成终端">
      {isLocal && projectId && cwd ? (
        <LocalTerminals
          key={projectId}
          projectId={projectId}
          cwd={cwd}
          api={workbenchApi}
          runRequest={runRequest?.projectId === projectId ? runRequest : null}
          onRunRequestConsumed={onRunRequestConsumed}
          onSendOutputToChat={onSendOutputToChat}
          onClose={onClose}
        />
      ) : (
        <>
          <header className="ws-terminal-head">
            <span className="ws-terminal-title">终端</span>
            <CloseDrawer onClose={onClose} />
          </header>
          <p className="ws-terminal-empty ws-terminal-placeholder">
            {isLocal
              ? "请先在左侧选择一个项目。"
              : "交互式终端仅支持本机项目。"}
          </p>
        </>
      )}
    </section>
  );
}

interface LocalTerminalsProps {
  projectId: string;
  cwd: string;
  api: WorkbenchApi;
  runRequest?: TerminalRunRequest | null;
  onRunRequestConsumed?: (seq: number) => void;
  onSendOutputToChat?: (text: string) => void;
  onClose: () => void;
}

function LocalTerminals({
  projectId,
  cwd,
  api,
  runRequest,
  onRunRequestConsumed,
  onSendOutputToChat,
  onClose,
}: LocalTerminalsProps) {
  const [tabs, setTabs] = useState<TerminalTab[]>(() =>
    runRequest ? [] : [{ id: "1", title: "终端 1", generation: 0 }],
  );
  const [activeId, setActiveId] = useState(() => (runRequest ? "" : "1"));
  const [selection, setSelection] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const nextId = useRef(runRequest ? 0 : 1);
  const acceptedRun = useRef<number | null>(null);
  const views = useRef(new Map<string, TerminalView>());
  const activeSelection = selection?.id === activeId ? selection.text : "";

  useEffect(() => {
    if (!runRequest || acceptedRun.current === runRequest.seq) return;
    acceptedRun.current = runRequest.seq;
    onRunRequestConsumed?.(runRequest.seq);
    if (tabs.length >= MAX_TABS) {
      setNotice("终端标签已达上限，关闭一个标签后再运行脚本。");
      return;
    }
    const id = String(++nextId.current);
    setTabs((current) => [
      ...current,
      {
        id,
        title: runRequest.label || "项目脚本",
        script: runRequest.command,
        generation: 0,
      },
    ]);
    setActiveId(id);
    setNotice("");
  }, [onRunRequestConsumed, runRequest, tabs.length]);

  function closeTab(tab: TerminalTab) {
    const remaining = tabs.filter(({ id }) => id !== tab.id);
    setTabs(remaining);
    if (tab.id === activeId) {
      setActiveId(remaining.at(-1)?.id ?? "");
      setSelection(null);
    }
    setNotice("");
  }

  function addTab() {
    if (tabs.length >= MAX_TABS) return;
    const id = String(++nextId.current);
    setTabs([...tabs, { id, title: `终端 ${id}`, generation: 0 }]);
    setActiveId(id);
    setSelection(null);
  }

  function sendSelection() {
    if (!activeSelection || !onSendOutputToChat) return;
    const text = activeSelection.slice(0, 4000);
    const fence = "`".repeat(
      Math.max(
        3,
        ...Array.from(text.matchAll(/`+/g), (match) => match[0].length + 1),
      ),
    );
    onSendOutputToChat(`终端输出：\n${fence}\n${text}\n${fence}\n`);
  }

  return (
    <>
      <header className="ws-terminal-head">
        <div className="ws-terminal-head-left">
          <div
            className="ws-terminal-tabs"
            role="tablist"
            aria-label="终端会话"
          >
            {tabs.map((tab) => (
              <div
                key={tab.id}
                className={`ws-terminal-tab${tab.id === activeId ? " active" : ""}`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab.id === activeId}
                  className="ws-terminal-tab-btn"
                  title={tab.title}
                  onClick={() => {
                    setActiveId(tab.id);
                    setSelection(null);
                  }}
                >
                  <Icon name="terminal" size={11} />
                  <span>{tab.title}</span>
                </button>
                <button
                  type="button"
                  className="ws-icon-btn xs ws-terminal-tab-close"
                  aria-label={`关闭 ${tab.title}`}
                  onClick={() => closeTab(tab)}
                >
                  <Icon name="close" size={10} />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            disabled={tabs.length >= MAX_TABS}
            className="ws-icon-btn xs"
            title="新建终端标签"
            aria-label="新建终端标签"
            onClick={addTab}
          >
            <Icon name="plus" size={12} />
          </button>
          <code className="ws-terminal-cwd" title={cwd}>
            {cwd}
          </code>
        </div>
        <div className="ws-terminal-head-right">
          {onSendOutputToChat && (
            <button
              type="button"
              className="ws-terminal-action"
              disabled={!activeSelection}
              title="将选中的输出加入当前对话"
              onClick={sendSelection}
            >
              加入对话
            </button>
          )}
          <button
            type="button"
            className="ws-terminal-action"
            disabled={!activeId}
            title="清空终端滚动记录"
            onClick={() => views.current.get(activeId)?.clear()}
          >
            清空
          </button>
          <CloseDrawer onClose={onClose} />
        </div>
      </header>
      {notice && (
        <p className="ws-terminal-notice" role="status">
          {notice}
        </p>
      )}
      {tabs.length === 0 && (
        <div className="ws-terminal-placeholder">
          <p>所有终端已关闭。</p>
          <button type="button" className="ws-terminal-action" onClick={addTab}>
            打开终端
          </button>
        </div>
      )}
      <div className="ws-terminal-panes">
        <Suspense
          fallback={
            <p className="ws-terminal-placeholder" role="status">
              正在载入终端…
            </p>
          }
        >
          {tabs.map((tab) => (
            <TerminalSessionPane
              key={`${tab.id}:${tab.generation}`}
              api={api}
              projectId={projectId}
              script={tab.script}
              title={tab.title}
              visible={tab.id === activeId}
              onView={(view) => {
                if (view) views.current.set(tab.id, view);
                else views.current.delete(tab.id);
              }}
              onSelection={(text) => {
                if (tab.id === activeId) setSelection({ id: tab.id, text });
              }}
              onRestart={() =>
                setTabs((current) =>
                  current.map((item) =>
                    item.id === tab.id
                      ? {
                          ...item,
                          script: undefined,
                          generation: item.generation + 1,
                        }
                      : item,
                  ),
                )
              }
            />
          ))}
        </Suspense>
      </div>
    </>
  );
}

function CloseDrawer({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      className="ws-icon-btn sm"
      title="关闭终端 (⌘J)"
      aria-label="关闭终端"
      onClick={onClose}
    >
      <Icon name="close" size={12} />
    </button>
  );
}
