// ConsoleChat: T3 Code-inspired self-contained chat panel for one managed thread
// (local or remote). Each instance retains its own device identity, cursor,
// model catalog, and pending-send state. Inactive tabs pause long-polling.

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import type { ControllerBridge } from "../controllerBridge";
import type { AgentModel } from "../controllerTypes";
import {
  applyThreadReplay,
  UnsupportedThreadSchemaError,
} from "../managedState";
import type { BridgeError, ThreadSnapshot } from "../types";
import { Icon } from "./Icons";
import { ThinkingTrace } from "./ThinkingTrace";
import { buildTimelineItems } from "./thinkingTraceModel";
import { localWorkbenchApi } from "../workbenchApi";
import { ComposerVoice } from "./ComposerVoice";
import { ComposerAttachmentPicker, ComposerAttachmentStrip } from "./ComposerAttachments";
import {
  composeAttachmentMessage,
  historyImageSources,
  isImageAttachment,
  MANAGED_IMAGE_ATTACHMENTS,
  MAX_ATTACHMENTS_PER_KIND,
  prepareComposerAttachment,
  type ComposerAttachment,
} from "./composerAttachmentFiles";

interface ComposerPayload {
  commandId: string;
  messageId: string;
  draft: string;
  attachments: ComposerAttachment[];
  text: string;
  images: string[];
}

interface PendingMessage {
  draftVersion: number;
  payload: ComposerPayload;
  fromQueue: boolean;
}

const imageSupportError = "远程 Mac 版本暂不支持图片附件。请更新远程 ArcLink，或移除图片后继续。";

const SLASH_COMMANDS = [
  {
    cmd: "/review",
    label: "代码审查",
    desc: "审查当前 Git 改动并指出潜在风险",
    prompt: "请审查当前仓库的未提交改动（git diff），指出潜在 Bug、边界问题和改进建议。",
  },
  {
    cmd: "/fix",
    label: "定位并修复",
    desc: "分析报错并直接修复代码",
    prompt: "请帮我定位并修复以下问题：",
  },
  {
    cmd: "/explain",
    label: "解释代码",
    desc: "梳理解读核心模块的实现逻辑",
    prompt: "请结合代码解释以下模块的设计与执行流程：",
  },
  {
    cmd: "/test",
    label: "补充测试",
    desc: "为近期改动编写并运行单元测试",
    prompt: "请为当前改动补充单元测试，并运行测试确认全部通过。",
  },
  {
    cmd: "/commit",
    label: "生成提交",
    desc: "总结改动并生成规范的中文 Commit 信息",
    prompt: "请查看当前 git status 和 git diff，帮我按主题总结改动并给出规范的中文 commit message。",
  },
];

const THINKING_PREF_KEY = "arclink-show-thinking";

function loadThinkingPref(): boolean {
  try {
    const raw = window.localStorage.getItem(THINKING_PREF_KEY);
    return raw === null ? true : raw !== "false";
  } catch {
    return true;
  }
}

const newId = () => crypto.randomUUID();
const providerLabel = (p: string) =>
  p === "claude" ? "Claude" : p === "codex" ? "Codex" : p;
const active = (s: string) =>
  ["queued", "starting", "running", "waiting_approval"].includes(s);
const statusText = (s: string) =>
  ({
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

function statusTone(status: string, canInteract: boolean): string {
  if (!canInteract) return "connecting";
  if (status === "waiting_approval") return "warning";
  if (active(status)) return "connecting";
  if (status === "failed" || status === "outcome_unknown") return "error";
  return "online";
}

function shortFolder(path?: string | null): string {
  if (!path) return "";
  const clean = path.replace(/\/+$/, "");
  const parts = clean.split("/").filter(Boolean);
  if (parts.length <= 2) return clean;
  return `…/${parts.slice(-2).join("/")}`;
}

function normalizeError(error: unknown): BridgeError {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  )
    return {
      code:
        "code" in error && typeof error.code === "string"
          ? error.code
          : "unknown",
      message: error.message,
    };
  return {
    code: "unknown",
    message: typeof error === "string" ? error : "操作失败，请重试。",
  };
}

type MessageSegment =
  | { kind: "text"; text: string }
  | { kind: "code"; lang: string; code: string };

function parseMessageBlocks(raw: string): MessageSegment[] {
  if (!raw.includes("```")) {
    return [{ kind: "text", text: raw }];
  }
  const segments: MessageSegment[] = [];
  let lastIndex = 0;
  let opening: RegExpExecArray | undefined;
  for (const line of raw.matchAll(/^ {0,3}(`{3,})([^`\r\n]*)(?:\r?\n|$)/gm)) {
    if (!opening) {
      if (line[0].endsWith("\n")) opening = line;
      continue;
    }
    if (line[1].length < opening[1].length || line[2].trim()) continue;
    if (opening.index > lastIndex) {
      segments.push({ kind: "text", text: raw.slice(lastIndex, opening.index) });
    }
    segments.push({
      kind: "code",
      lang: opening[2].trim(),
      code: raw.slice(opening.index + opening[0].length, line.index).replace(/\r?\n$/, ""),
    });
    lastIndex = line.index + line[0].length;
    opening = undefined;
  }
  if (lastIndex < raw.length) {
    segments.push({ kind: "text", text: raw.slice(lastIndex) });
  }
  return segments;
}

function renderInlineFormatting(text: string) {
  if (!text.includes("`") && !text.includes("**") && !text.includes("](")) {
    return text;
  }
  const parts = text.split(
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g,
  );
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code className="chat-inline-code" key={idx}>
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    const link = part.match(/^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/);
    if (link) {
      return (
        <a
          key={idx}
          className="chat-md-link"
          href={link[2]}
          target="_blank"
          rel="noopener noreferrer"
        >
          {link[1]}
        </a>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function RichTextChunk({ text }: { text: string }) {
  // Preserve exact text when no markdown block syntax is present.
  if (!/(^|\n)\s*(#{1,3} |\s*[-*] |\d+\. |> )/m.test(text)) {
    return <span className="chat-text-chunk">{renderInlineFormatting(text)}</span>;
  }

  const lines = text.split("\n");
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];
  let listOrdered = false;
  let paraLines: string[] = [];

  const flushPara = () => {
    if (!paraLines.length) return;
    blocks.push(
      <p className="chat-md-p" key={`p-${blocks.length}`}>
        {renderInlineFormatting(paraLines.join("\n"))}
      </p>,
    );
    paraLines = [];
  };

  const flushList = () => {
    if (!listItems.length) return;
    const Tag = listOrdered ? "ol" : "ul";
    blocks.push(
      <Tag className="chat-md-list" key={`l-${blocks.length}`}>
        {listItems.map((item, idx) => (
          <li key={idx}>{renderInlineFormatting(item)}</li>
        ))}
      </Tag>,
    );
    listItems = [];
  };

  for (const line of lines) {
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    const ul = line.match(/^\s*[-*]\s+(.+)$/);
    const ol = line.match(/^\s*\d+\.\s+(.+)$/);
    const quote = line.match(/^>\s?(.*)$/);

    if (heading) {
      flushPara();
      flushList();
      const level = heading[1].length;
      blocks.push(
        <div className={`chat-md-h chat-md-h${level}`} key={`h-${blocks.length}`}>
          {renderInlineFormatting(heading[2])}
        </div>,
      );
    } else if (ul) {
      flushPara();
      if (listItems.length && listOrdered) flushList();
      listOrdered = false;
      listItems.push(ul[1]);
    } else if (ol) {
      flushPara();
      if (listItems.length && !listOrdered) flushList();
      listOrdered = true;
      listItems.push(ol[1]);
    } else if (quote) {
      flushPara();
      flushList();
      blocks.push(
        <blockquote className="chat-md-quote" key={`q-${blocks.length}`}>
          {renderInlineFormatting(quote[1])}
        </blockquote>,
      );
    } else if (line.trim() === "") {
      flushPara();
      flushList();
    } else {
      flushList();
      paraLines.push(line);
    }
  }
  flushPara();
  flushList();

  return <div className="chat-md-root">{blocks}</div>;
}

function MessageContent({
  text,
  copiedKey,
  onCopy,
  messageId,
}: {
  text: string;
  copiedKey: string | null;
  onCopy: (key: string, value: string) => void;
  messageId: string;
}) {
  const segments = useMemo(() => parseMessageBlocks(text), [text]);
  return (
    <div className="chat-msg-content">
      {segments.map((seg, idx) =>
        seg.kind === "code" ? (
          <div className="chat-code-block" key={idx}>
            <div className="chat-code-head">
              <span>{seg.lang || "code"}</span>
              <button
                type="button"
                className="chat-copy-btn"
                onClick={() => onCopy(`${messageId}:code:${idx}`, seg.code)}
              >
                <Icon
                  name={
                    copiedKey === `${messageId}:code:${idx}` ? "check" : "copy"
                  }
                  size={11}
                />
                <span>
                  {copiedKey === `${messageId}:code:${idx}` ? "已复制" : "复制"}
                </span>
              </button>
            </div>
            <pre>
              <code>{seg.code}</code>
            </pre>
          </div>
        ) : (
          <RichTextChunk text={seg.text} key={idx} />
        ),
      )}
    </div>
  );
}

export interface ConsoleChatProps {
  api: ControllerBridge;
  deviceId: string;
  threadId: string;
  deviceConnected?: boolean;
  active?: boolean;
  deviceName?: string;
  isLocal?: boolean;
  claudeSupported?: boolean;
  modelsSupported?: boolean;
  providerSwitchSupported?: boolean;
  gitBranch?: string | null;
  /** In the standalone workspace window, topbar + composer dock replace the duplicate status bar. */
  hideHeaderChrome?: boolean;
  /** Called when the thread title becomes known (for tab label). */
  onTitle?: (title: string) => void;
  /** Called when thread status changes (for tab indicator). */
  onStatus?: (status: string) => void;
  /** External trigger to inject an @file mention into the composer. */
  pendingMention?: { seq: number; path: string } | null;
  /** External trigger to inject rich context text (e.g. browser URL / terminal output). */
  pendingContext?: { seq: number; text: string } | null;
}

export function ConsoleChat({
  api,
  deviceId,
  threadId,
  deviceConnected = true,
  active: isActive = true,
  deviceName,
  isLocal = false,
  claudeSupported = false,
  modelsSupported = false,
  providerSwitchSupported = false,
  gitBranch = null,
  hideHeaderChrome = false,
  onTitle,
  onStatus,
  pendingMention = null,
  pendingContext = null,
}: ConsoleChatProps) {
  const [snapshot, setSnapshot] = useState<ThreadSnapshot | null>(null);
  const [syncAttempt, setSyncAttempt] = useState(0);
  const [draft, updateDraft] = useState("");
  const draftVersion = useRef(0);
  const setDraft = useCallback((value: SetStateAction<string>) => {
    ++draftVersion.current;
    updateDraft(value);
  }, []);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [preparingAttachments, setPreparingAttachments] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const intakeBusy = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [expandThinking, setExpandThinking] = useState<boolean>(loadThinkingPref);
  const [elapsedSecs, setElapsedSecs] = useState(0);
  const [modelsByProvider, setModelsByProvider] = useState<
    Record<string, AgentModel[]>
  >({});
  const [mentionFiles, setMentionFiles] = useState<string[]>([]);
  const [menuIndex, setMenuIndex] = useState(0);
  const [queuedMessage, setQueuedMessage] = useState<ComposerPayload | null>(null);
  const [queueBlocked, setQueueBlocked] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIdx, setFindIdx] = useState(0);
  const lastMentionSeq = useRef(0);
  const lastContextSeq = useRef(0);
  const itemRefs = useRef<Record<string, HTMLElement | null>>({});
  const findInputRef = useRef<HTMLInputElement>(null);

  const generation = useRef(0);
  const current = useRef<ThreadSnapshot | null>(null);
  const pendingMessage = useRef<PendingMessage | null>(null);
  const messagesBox = useRef<HTMLDivElement>(null);
  const messagesEnd = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pinnedToBottom = useRef(true);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Tab label callbacks are presentation, not part of the remote subscription.
  const callbacks = useRef({ onTitle, onStatus });
  useEffect(() => {
    callbacks.current = { onTitle, onStatus };
  }, [onTitle, onStatus]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  const canInteract = connected && deviceConnected && isActive;
  const hasDraftPayload = Boolean(draft.trim() || attachments.length);
  const activeRun = snapshot?.runs?.find((r) => active(r.status));
  const running = !!activeRun;
  const uncertainRun =
    snapshot?.runs?.some((r) => r.status === "outcome_unknown") ?? false;
  const pendingApprovals = useMemo(
    () => snapshot?.approvals?.filter((a) => a.state === "pending") ?? [],
    [snapshot?.approvals],
  );
  const timelineItems = useMemo(
    () => buildTimelineItems(snapshot?.messages ?? []),
    [snapshot?.messages],
  );
  const lastItemIsLiveTrace =
    running &&
    pendingApprovals.length === 0 &&
    timelineItems.length > 0 &&
    timelineItems[timelineItems.length - 1].kind === "trace";

  // Live elapsed timer for the active thinking/execution turn
  useEffect(() => {
    if (!running) {
      setElapsedSecs(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedSecs(0);
    const timer = setInterval(() => {
      setElapsedSecs(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [running, activeRun?.id]);

  const toggleExpandThinking = useCallback(() => {
    setExpandThinking((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(THINKING_PREF_KEY, String(next));
      } catch {
        // Ignore storage errors in restricted contexts.
      }
      return next;
    });
  }, []);
  const threadIdle =
    snapshot?.thread.status === "idle" &&
    !running &&
    !uncertainRun &&
    !uncertain &&
    pendingApprovals.length === 0;
  const canSwitchProvider =
    providerSwitchSupported && canInteract && !busy && threadIdle;
  const canSwitchModel =
    modelsSupported &&
    canInteract &&
    !busy &&
    threadIdle &&
    typeof api.threadSetModel === "function";

  const currentProvider = snapshot?.thread.provider_id ?? "codex";
  const modelCacheKey = `${deviceId}:${currentProvider}`;
  const availableModels = useMemo(() => {
    const list = modelsByProvider[modelCacheKey] ?? [];
    const selected = snapshot?.thread.model?.trim();
    if (selected && !list.some((m) => m.id === selected)) {
      return [{ id: selected, name: selected }, ...list];
    }
    return list;
  }, [modelCacheKey, modelsByProvider, snapshot?.thread.model]);

  const completeSend = useCallback((pending: PendingMessage) => {
    if (pendingMessage.current !== pending) return;
    pendingMessage.current = null;
    setUncertain(false);
    if (pending.fromQueue) {
      setQueuedMessage(null);
      return;
    }
    if (draftVersion.current === pending.draftVersion) setDraft("");
    const sentIds = new Set(pending.payload.attachments.map((file) => file.id));
    setAttachments((prev) => prev.filter((file) => !sentIds.has(file.id)));
  }, [setDraft]);

  const publish = useCallback((next: ThreadSnapshot) => {
    current.current = next;
    setSnapshot(next);
    callbacks.current.onTitle?.(next.thread.title);
    callbacks.current.onStatus?.(next.thread.status);
    const pending = pendingMessage.current;
    if (
      pending &&
      next.messages.some((m) => m.client_message_id === pending.payload.messageId)
    ) {
      completeSend(pending);
    }
  }, [completeSend]);

  // Reset only when the remote identity changes, never for tab callbacks or reconnects.
  useEffect(() => {
    ++generation.current;
    pendingMessage.current = null;
    pinnedToBottom.current = true;
    setShowJumpBottom(false);
    setSnapshot(null);
    current.current = null;
    setConnected(false);
    setUncertain(false);
    setBusy(false);
    setDraft("");
    intakeBusy.current = false;
    setAttachments([]);
    setPreparingAttachments(false);
    setDraggingFiles(false);
    setAttachmentError(null);
    setQueuedMessage(null);
    setQueueBlocked(false);
    setError(null);
    return () => {
      ++generation.current;
    };
  }, [api, deviceId, threadId, setDraft]);

  // --- sync loop ---
  useEffect(() => {
    if (!threadId || !deviceId || !deviceConnected || !isActive) {
      if (!deviceConnected) setConnected(false);
      return;
    }
    const epoch = generation.current;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const valid = () => !cancelled && generation.current === epoch;
    const run = async () => {
      let state: ThreadSnapshot | null = current.current;
      while (valid()) {
        try {
          const latest = current.current;
          if (state && latest && BigInt(latest.sequence) >= BigInt(state.sequence))
            state = latest;
          const fetchedSnapshot = !state;
          if (!state) state = await api.threadSnapshot(deviceId, threadId);
          if (!valid()) return;
          publish(state);
          if (fetchedSnapshot) {
            setConnected(true);
            setError(null);
          }
          const replay = await api.threadWait(
            deviceId,
            state.environment_id,
            threadId,
            state.sequence,
          );
          if (!valid()) return;
          const base: ThreadSnapshot =
            current.current &&
            current.current.thread.id === threadId &&
            BigInt(current.current.sequence) >= BigInt(state.sequence)
              ? current.current
              : state;
          const next: ThreadSnapshot =
            BigInt(base.sequence) > BigInt(replay.sequence)
              ? base
              : applyThreadReplay(base, replay);
          state = next;
          publish(next);
          setConnected(true);
          setError(null);
        } catch (cause) {
          if (!valid()) return;
          setConnected(false);
          const failure = normalizeError(cause);
          if (failure.code === "resync_required") {
            state = null;
            continue;
          }
          setError(`${failure.code}: ${failure.message}`);
          if (cause instanceof UnsupportedThreadSchemaError) return;
          await new Promise<void>((r) => {
            retryTimer = setTimeout(r, 1500);
          });
          // Resume wait from the last applied durable cursor after transport errors.
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [api, deviceId, threadId, deviceConnected, isActive, publish, syncAttempt]);

  // --- fetch model catalog for current provider (T3 Code composer pick) ---
  useEffect(() => {
    if (
      !modelsSupported ||
      !snapshot ||
      !deviceConnected ||
      !isActive ||
      modelsByProvider[modelCacheKey] !== undefined
    ) {
      return;
    }
    let cancelled = false;
    void api
      .listAgentModels(deviceId, currentProvider)
      .then((models) => {
        if (cancelled) return;
        setModelsByProvider((prev) => ({
          ...prev,
          [modelCacheKey]: Array.isArray(models) ? models : [],
        }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    api,
    currentProvider,
    deviceConnected,
    deviceId,
    isActive,
    modelCacheKey,
    modelsByProvider,
    modelsSupported,
    snapshot,
  ]);

  // Inject @file mention triggered from Right Inspector Panel
  useEffect(() => {
    if (pendingMention && pendingMention.seq !== lastMentionSeq.current) {
      lastMentionSeq.current = pendingMention.seq;
      setDraft((prev) => {
        const sep = prev && !prev.endsWith(" ") && !prev.endsWith("\n") ? " " : "";
        return `${prev}${sep}@${pendingMention.path} `;
      });
      textareaRef.current?.focus();
    }
  }, [pendingMention]);

  // Detect active @file mention or /slash command in composer draft
  const slashMatch = useMemo(() => {
    if (!draft.startsWith("/") || draft.includes(" ") || draft.includes("\n")) {
      return null;
    }
    const q = draft.toLowerCase();
    const items = SLASH_COMMANDS.filter(
      (c) => c.cmd.startsWith(q) || c.label.includes(q.slice(1)),
    );
    return items.length > 0 ? items : null;
  }, [draft]);

  const mentionMatch = useMemo(() => {
    if (!isLocal || !snapshot?.thread.cwd) return null;
    const m = draft.match(/(?:^|\s)@([^\s@]*)$/);
    return m ? m[1] : null;
  }, [draft, isLocal, snapshot?.thread.cwd]);

  useEffect(() => {
    if (mentionMatch === null || !snapshot?.thread.cwd || !isLocal) {
      setMentionFiles([]);
      return;
    }
    let cancelled = false;
    void localWorkbenchApi
      .listFiles(snapshot.thread.cwd, mentionMatch, 10)
      .then((list) => {
        if (!cancelled) {
          setMentionFiles(list);
          setMenuIndex(0);
        }
      })
      .catch(() => {
        if (!cancelled) setMentionFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isLocal, mentionMatch, snapshot?.thread.cwd]);

  const activePopupItems = slashMatch
    ? slashMatch.map((s) => ({
        key: s.cmd,
        title: s.cmd,
        subtitle: `${s.label} · ${s.desc}`,
        apply: () => setDraft(s.prompt),
      }))
    : mentionMatch !== null && mentionFiles.length > 0
      ? mentionFiles.map((f) => ({
          key: f,
          title: `@${f}`,
          subtitle: "引用文件",
          apply: () =>
            setDraft((prev) => prev.replace(/@[^\s@]*$/, `@${f} `)),
        }))
      : null;

  useEffect(() => {
    setMenuIndex(0);
  }, [slashMatch?.length, mentionFiles.length]);

  // Inject external context text (e.g. browser URL or terminal output)
  useEffect(() => {
    if (pendingContext && pendingContext.seq !== lastContextSeq.current) {
      lastContextSeq.current = pendingContext.seq;
      setDraft((prev) => (prev ? `${prev}\n${pendingContext.text}` : pendingContext.text));
      textareaRef.current?.focus();
    }
  }, [pendingContext]);

  // Cmd+F in-thread search shortcut
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFindOpen(true);
        setTimeout(() => findInputRef.current?.focus(), 0);
      } else if (e.key === "Escape" && findOpen) {
        e.preventDefault();
        setFindOpen(false);
        setFindQuery("");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [findOpen, isActive]);

  const findMatches = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q) return [];
    const matchedIds: string[] = [];
    for (const item of timelineItems) {
      if (item.kind === "user" || item.kind === "assistant") {
        if ((item.message.content.text ?? "").toLowerCase().includes(q)) {
          matchedIds.push(item.id);
        }
      } else if (item.kind === "trace") {
        if (
          item.steps.some(
            (s) =>
              s.text.toLowerCase().includes(q) ||
              s.title.toLowerCase().includes(q) ||
              (s.detail ?? "").toLowerCase().includes(q),
          )
        ) {
          matchedIds.push(item.id);
        }
      }
    }
    return matchedIds;
  }, [findQuery, timelineItems]);

  const activeFindId =
    findMatches.length > 0 ? findMatches[findIdx % findMatches.length] : null;

  useEffect(() => {
    setFindIdx(0);
  }, [findQuery]);

  useEffect(() => {
    if (activeFindId) {
      itemRefs.current[activeFindId]?.scrollIntoView?.({
        behavior: "smooth",
        block: "center",
      });
    }
  }, [activeFindId, findIdx]);

  // Auto-resize composer textarea cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft]);

  // Smart auto-scroll: follow new messages only when already pinned near the bottom
  useEffect(() => {
    if (pinnedToBottom.current) {
      messagesEnd.current?.scrollIntoView?.({ behavior: "smooth" });
    }
  }, [snapshot?.messages.length, running, pendingApprovals.length]);

  const handleMessagesScroll = useCallback(() => {
    const el = messagesBox.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 48;
    pinnedToBottom.current = nearBottom;
    setShowJumpBottom(!nearBottom && (snapshot?.messages.length ?? 0) > 0);
  }, [snapshot?.messages.length]);

  const jumpToBottom = useCallback(() => {
    pinnedToBottom.current = true;
    setShowJumpBottom(false);
    messagesEnd.current?.scrollIntoView?.({ behavior: "smooth" });
  }, []);

  const handleCopy = useCallback((key: string, value: string) => {
    if (!value) return;
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopiedKey(null), 1500);
  }, []);

  const action = useCallback(
    async (op: () => Promise<unknown>) => {
      if (busy) return;
      const epoch = generation.current;
      setBusy(true);
      setError(null);
      try {
        await op();
      } catch (e) {
        if (generation.current === epoch) setError(normalizeError(e).message);
      } finally {
        if (generation.current === epoch) setBusy(false);
      }
    },
    [busy],
  );

  const requireImageSupport = useCallback(async () => {
    if (isLocal) return;
    let capabilities: string[];
    try {
      ({ capabilities } = await api.describeEnvironment(deviceId));
    } catch (cause) {
      if (normalizeError(cause).code !== "unsupported") throw cause;
      capabilities = [];
    }
    if (!capabilities.includes(MANAGED_IMAGE_ATTACHMENTS)) {
      throw new Error(imageSupportError);
    }
  }, [api, deviceId, isLocal]);

  useEffect(() => {
    if (!isActive) return;
    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", preventFileNavigation);
    window.addEventListener("drop", preventFileNavigation);
    return () => {
      window.removeEventListener("dragover", preventFileNavigation);
      window.removeEventListener("drop", preventFileNavigation);
    };
  }, [isActive]);

  const addAttachments = async (files: File[]) => {
    if (!files.length || !canInteract || intakeBusy.current) return;
    const epoch = generation.current;
    const count = { image: 0, text: 0 };
    for (const attachment of attachments) ++count[attachment.kind];
    const accepted: ComposerAttachment[] = [];
    const problems = new Set<string>();
    let checkedImageSupport: Promise<void> | undefined;
    intakeBusy.current = true;
    setPreparingAttachments(true);
    setAttachmentError(null);
    for (const file of files) {
      if (generation.current !== epoch) return;
      const kind = isImageAttachment(file) ? "image" : "text";
      if (count[kind] >= MAX_ATTACHMENTS_PER_KIND) {
        problems.add(kind === "image" ? "最多添加 4 张图片。" : "最多添加 4 个文本附件。");
        continue;
      }
      try {
        if (kind === "image") await (checkedImageSupport ??= requireImageSupport());
        accepted.push(await prepareComposerAttachment(file, kind));
        ++count[kind];
      } catch (cause) {
        problems.add(normalizeError(cause).message);
      }
    }
    if (generation.current !== epoch) return;
    intakeBusy.current = false;
    setPreparingAttachments(false);
    setAttachments((prev) => [...prev, ...accepted]);
    setAttachmentError(problems.size ? [...problems].join(" ") : null);
  };

  const sendPayload = useCallback(
    async (payload: ComposerPayload, fromQueue: boolean) => {
      if (
        !snapshot ||
        pendingMessage.current ||
        busy ||
        running ||
        uncertainRun ||
        uncertain ||
        !canInteract
      )
        return;
      const epoch = generation.current;
      const pending = { draftVersion: draftVersion.current, payload, fromQueue };
      pendingMessage.current = pending;
      pinnedToBottom.current = true;
      setShowJumpBottom(false);
      setBusy(true);
      setError(null);
      setAttachmentError(null);
      let dispatched = false;
      try {
        if (payload.images.length) await requireImageSupport();
        if (generation.current !== epoch) return;
        dispatched = true;
        const images: [string[]?] = payload.images.length ? [payload.images] : [];
        await api.threadSend(
          deviceId,
          payload.commandId,
          snapshot.thread.id,
          payload.messageId,
          payload.text,
          current.current?.thread.revision ?? snapshot.thread.revision,
          ...images,
        );
        if (generation.current === epoch) completeSend(pending);
      } catch (cause) {
        if (generation.current !== epoch) return;
        if (pendingMessage.current !== pending) return;
        const failure = normalizeError(cause);
        if (
          dispatched &&
          [
            "outcome_unknown",
            "timeout",
            "network_error",
            "disconnected",
            "protocol_error",
          ].includes(failure.code)
        ) {
          setUncertain(true);
        } else {
          pendingMessage.current = null;
          if (fromQueue) setQueueBlocked(true);
        }
        if (dispatched) setError(failure.message);
        else setAttachmentError(failure.message);
      } finally {
        if (generation.current === epoch) setBusy(false);
      }
    },
    [
      api,
      deviceId,
      snapshot,
      busy,
      running,
      uncertainRun,
      uncertain,
      canInteract,
      requireImageSupport,
      completeSend,
    ],
  );

  const send = () => {
    if (
      !snapshot || !hasDraftPayload || !canInteract || intakeBusy.current ||
      busy || uncertain || uncertainRun
    ) return;
    if (queuedMessage) {
      setError("已有待发送消息，请处理后再发送此草稿。");
      return;
    }
    try {
      const payload = {
        commandId: newId(),
        messageId: newId(),
        draft,
        attachments,
        ...composeAttachmentMessage(draft, attachments, snapshot.thread.provider_id),
      };
      if (running) {
        setQueuedMessage(payload);
        setQueueBlocked(false);
        setDraft("");
        setAttachments([]);
        setAttachmentError(null);
      } else {
        void sendPayload(payload, false);
      }
    } catch (cause) {
      setError(normalizeError(cause).message);
    }
  };

  // Auto-dispatch queued follow-up message once the active run finishes
  useEffect(() => {
    if (
      queuedMessage &&
      !queueBlocked &&
      !running &&
      !busy &&
      !uncertain &&
      !uncertainRun &&
      canInteract &&
      snapshot
    ) {
      void sendPayload(queuedMessage, true);
    }
  }, [
    busy,
    canInteract,
    queuedMessage,
    queueBlocked,
    running,
    sendPayload,
    snapshot,
    uncertain,
    uncertainRun,
  ]);

  const switchProvider = useCallback(
    async (targetProvider: string) => {
      if (
        !snapshot ||
        !canSwitchProvider ||
        targetProvider === snapshot.thread.provider_id
      ) {
        return;
      }
      await action(async () => {
        await api.threadSetProvider(
          deviceId,
          newId(),
          snapshot.thread.id,
          targetProvider,
          null,
          snapshot.thread.revision,
        );
        const latest = await api.threadSnapshot(deviceId, snapshot.thread.id);
        publish(latest);
      });
    },
    [action, api, canSwitchProvider, deviceId, publish, snapshot],
  );

  const switchModel = useCallback(
    async (targetModel: string) => {
      if (!snapshot || !canSwitchModel) return;
      const nextModel = targetModel.trim() || null;
      if ((snapshot.thread.model ?? null) === nextModel) return;
      await action(async () => {
        await api.threadSetModel(
          deviceId,
          newId(),
          snapshot.thread.id,
          nextModel,
          snapshot.thread.revision,
        );
        const latest = await api.threadSnapshot(deviceId, snapshot.thread.id);
        publish(latest);
      });
    },
    [action, api, canSwitchModel, deviceId, publish, snapshot],
  );

  if (!snapshot) {
    return (
      <div className="console-chat-loading">
        {!error && <span className="spinner" />}
        <p>
          {error
            ? "对话同步失败，正在重试…"
            : deviceConnected
              ? "正在同步对话…"
              : "重新连接中"}
        </p>
        {error && (
          <div className="console-inline-error" role="alert">
            <Icon name="alert" size={14} />
            <span>{error}</span>
            {deviceConnected && (
              <button type="button" className="text-button" onClick={() => {
                setError(null);
                setSyncAttempt((attempt) => attempt + 1);
              }}>
                重试同步
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const tone = statusTone(snapshot.thread.status, canInteract);
  const displayStatus = canInteract
    ? statusText(snapshot.thread.status)
    : "重新连接中";

  return (
    <div className="console-chat-body t3-chat">
      {!hideHeaderChrome && (
        <div className="console-chat-status-bar">
          <div className="chat-status-left">
            <span className={`status-dot ${tone}`} />
            {(isLocal || deviceName) && (
              <span className={`chat-scope-badge ${isLocal ? "local" : ""}`}>
                {isLocal ? "本机" : deviceName}
              </span>
            )}
            <span className="chat-provider-pill">
              {providerLabel(snapshot.thread.provider_id)}
            </span>
            <span className="chat-status-label subtle">{displayStatus}</span>
            {snapshot.thread.cwd && (
              <span className="chat-cwd-pill" title={snapshot.thread.cwd}>
                <Icon name="folder" size={11} />
                <span>{shortFolder(snapshot.thread.cwd)}</span>
              </span>
            )}
          </div>
          <div className="chat-status-right">
            {running && (
              <button
                type="button"
                className="button danger-outline compact chat-stop-btn"
                disabled={busy || !canInteract}
                onClick={() =>
                  void action(() =>
                    api.threadInterrupt(deviceId, newId(), snapshot.thread.id),
                  )
                }
              >
                <Icon name="stop" size={10} />
                <span>停止</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div className="chat-messages-wrap">
        {findOpen && (
          <div className="chat-find-bar" role="search" aria-label="对话内搜索">
            <Icon name="search" size={12} />
            <input
              ref={findInputRef}
              className="chat-find-input"
              placeholder="在当前对话中查找…"
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && findMatches.length > 0) {
                  e.preventDefault();
                  setFindIdx((i) =>
                    e.shiftKey
                      ? (i - 1 + findMatches.length) % findMatches.length
                      : (i + 1) % findMatches.length,
                  );
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setFindOpen(false);
                  setFindQuery("");
                }
              }}
            />
            {findQuery && (
              <span className="chat-find-count">
                {findMatches.length > 0
                  ? `${(findIdx % findMatches.length) + 1}/${findMatches.length}`
                  : "0/0"}
              </span>
            )}
            <button
              type="button"
              className="ws-icon-btn xs"
              aria-label="关闭查找"
              onClick={() => {
                setFindOpen(false);
                setFindQuery("");
              }}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        )}

        {/* Timeline Minimap Tick Rail (T3 Code style) */}
        {hideHeaderChrome && timelineItems.length >= 2 && (
          <nav className="chat-minimap" aria-label="对话时间轴导航">
            {timelineItems.map((item) => {
              const kindCls =
                item.kind === "user" || item.kind === "assistant"
                  ? item.message.role
                  : item.kind === "trace"
                    ? "trace"
                    : "switch";
              const title =
                item.kind === "user" || item.kind === "assistant"
                  ? (item.message.content.text ?? "").slice(0, 60)
                  : item.kind === "trace"
                    ? `思考与执行 · ${item.steps.length} 步`
                    : "切换 Agent";
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`chat-minimap-tick ${kindCls}${activeFindId === item.id ? " match" : ""}`}
                  title={title}
                  aria-label={`跳转到 ${title || kindCls}`}
                  onClick={() =>
                    itemRefs.current[item.id]?.scrollIntoView?.({
                      behavior: "smooth",
                      block: "start",
                    })
                  }
                />
              );
            })}
          </nav>
        )}

        <div
          className="console-messages"
          ref={messagesBox}
          onScroll={handleMessagesScroll}
          aria-live="polite"
        >
          {snapshot.has_older_messages && (
            <button
              type="button"
              className="text-button console-load-older"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  const epoch = generation.current;
                  const page = await api.threadHistory(
                    deviceId,
                    snapshot.thread.id,
                    snapshot.messages[0]?.id ?? null,
                  );
                  if (
                    generation.current !== epoch ||
                    current.current?.thread.id !== snapshot.thread.id
                  )
                    return;
                  const next = current.current;
                  const existing = new Set(next.messages.map((m) => m.id));
                  publish({
                    ...next,
                    messages: [
                      ...page.messages.filter((m) => !existing.has(m.id)),
                      ...next.messages,
                    ],
                    has_older_messages: page.has_more,
                  });
                })
              }
            >
              加载更早消息
            </button>
          )}

          {!snapshot.messages.length && (
            <div className="chat-empty-state">
              <div className="chat-empty-icon">
                <Icon name="terminal" size={20} />
              </div>
              <p className="chat-empty-title">
                与 {providerLabel(snapshot.thread.provider_id)} 开始工作
              </p>
              <p className="subtle centered console-chat-empty-hint">
                在下方输入消息，开始与 {providerLabel(snapshot.thread.provider_id)}{" "}
                协作。
              </p>
              <div className="chat-empty-meta">
                {snapshot.thread.cwd && (
                  <code className="chat-empty-cwd" title={snapshot.thread.cwd}>
                    {shortFolder(snapshot.thread.cwd)}
                  </code>
                )}
                {gitBranch && (
                  <span className="chat-empty-branch">
                    <Icon name="branch" size={11} />
                    {gitBranch}
                  </span>
                )}
              </div>
            </div>
          )}

          {timelineItems.map((item, itemIndex) => {
            if (item.kind === "switch") {
              return (
                <div className="chat-system-divider" key={item.id}>
                  <span>
                    已切换 Agent：{providerLabel(item.from)} →{" "}
                    {providerLabel(item.to)}
                  </span>
                </div>
              );
            }

            if (item.kind === "trace") {
              const isTailLive =
                lastItemIsLiveTrace && itemIndex === timelineItems.length - 1;
              return (
                <div
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[item.id] = el;
                  }}
                  className={`chat-timeline-slot${activeFindId === item.id ? " find-highlight" : ""}`}
                >
                  <ThinkingTrace
                    steps={item.steps}
                    defaultExpanded={expandThinking}
                    isLiveRun={isTailLive}
                    liveLabel={`${providerLabel(snapshot.thread.provider_id)} ${statusText(activeRun?.status ?? snapshot.thread.status)}…`}
                    elapsedSecs={elapsedSecs}
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                    renderText={(text) => <RichTextChunk text={text} />}
                  />
                </div>
              );
            }

            const msg = item.message;
            const text = msg.content.text ?? "";
            const imageSources = historyImageSources(msg.content.images);
            const msgCopyKey = `${msg.id}:msg`;
            const isUserMsg = msg.role === "user";
            const author = isUserMsg
              ? "你"
              : msg.content.provider_id
                ? providerLabel(msg.content.provider_id)
                : "助手";

            return (
              <article
                ref={(el) => {
                  itemRefs.current[item.id] = el;
                }}
                className={`managed-message ${msg.role}${msg.content.failed === true ? " failed" : ""}${activeFindId === item.id ? " find-highlight" : ""}`}
                key={msg.id}
              >
                {!isUserMsg && !hideHeaderChrome && (
                  <div className="chat-msg-head">
                    <div className="chat-msg-author-row">
                      <span
                        className={`chat-agent-avatar ${msg.content.provider_id ?? "assistant"}`}
                        aria-hidden="true"
                      >
                        {author.slice(0, 1).toUpperCase()}
                      </span>
                      <small className="console-msg-author">{author}</small>
                      {msg.role === "assistant" && msg.content.model && (
                        <span className="chat-msg-model">{msg.content.model}</span>
                      )}
                    </div>
                    {text && (
                      <button
                        type="button"
                        className="chat-msg-copy"
                        aria-label="复制消息"
                        title="复制消息"
                        onClick={() => handleCopy(msgCopyKey, text)}
                      >
                        <Icon
                          name={copiedKey === msgCopyKey ? "check" : "copy"}
                          size={11}
                        />
                      </button>
                    )}
                  </div>
                )}
                {!isUserMsg && hideHeaderChrome && text && (
                  <button
                    type="button"
                    className="chat-msg-copy chat-assistant-copy"
                    aria-label="复制消息"
                    title="复制消息"
                    onClick={() => handleCopy(msgCopyKey, text)}
                  >
                    <Icon
                      name={copiedKey === msgCopyKey ? "check" : "copy"}
                      size={12}
                    />
                  </button>
                )}
                {isUserMsg && text && (
                  <button
                    type="button"
                    className="chat-msg-copy chat-user-copy"
                    aria-label="复制消息"
                    title="复制消息"
                    onClick={() => handleCopy(msgCopyKey, text)}
                  >
                    <Icon
                      name={copiedKey === msgCopyKey ? "check" : "copy"}
                      size={11}
                    />
                  </button>
                )}
                {imageSources.length > 0 && (
                  <div className="chat-message-images">
                    {imageSources.map((src, index) => (
                      <img key={index} src={src} alt={`消息图片 ${index + 1}`} loading="lazy" />
                    ))}
                  </div>
                )}
                {text && (
                  <MessageContent
                    text={text}
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                    messageId={msg.id}
                  />
                )}
                {msg.content.failed === true && (
                  <small className="danger-text chat-msg-failed">执行失败</small>
                )}
              </article>
            );
          })}

          {running && pendingApprovals.length === 0 && !lastItemIsLiveTrace && (
            <div className="t3-live-thinking" role="status">
              <span className="t3-trace-spinner" aria-hidden="true" />
              <span className="t3-trace-title shimmer">
                {providerLabel(snapshot.thread.provider_id)}{" "}
                {statusText(activeRun?.status ?? snapshot.thread.status)}…
              </span>
              {elapsedSecs > 0 && (
                <span className="t3-trace-elapsed">{elapsedSecs}s</span>
              )}
            </div>
          )}

          {pendingApprovals.map((approval) => (
            <article className="managed-approval t3-approval" key={approval.id}>
              <div className="t3-approval-head">
                <span className="status-dot warning" />
                <strong>需要批准 · {approval.kind}</strong>
              </div>
              <p className="t3-approval-target">{approval.target}</p>
              <pre>{approval.detail}</pre>
              <div className="managed-actions">
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy || !canInteract}
                  onClick={() =>
                    void action(() =>
                      api.threadApproval(
                        deviceId,
                        newId(),
                        snapshot.thread.id,
                        approval.id,
                        false,
                      ),
                    )
                  }
                >
                  拒绝
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={busy || !canInteract}
                  onClick={() =>
                    void action(() =>
                      api.threadApproval(
                        deviceId,
                        newId(),
                        snapshot.thread.id,
                        approval.id,
                        true,
                      ),
                    )
                  }
                >
                  批准
                </button>
              </div>
            </article>
          ))}

          <div ref={messagesEnd} />
        </div>

        {showJumpBottom && (
          <button
            type="button"
            className="chat-jump-bottom"
            onClick={jumpToBottom}
            aria-label="回到底部"
          >
            <Icon name="down" size={12} />
            <span>回到底部</span>
          </button>
        )}
      </div>

      {uncertain && (
        <p role="status" className="subtle console-status-note">
          发送结果尚未确认，请等待同步。
        </p>
      )}
      {error && (
        <div className="console-inline-error chat-composer-error" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}

      {/* T3 Code Floating Composer Dock */}
      <div className="console-composer">
        {queuedMessage && (
          <div className="chat-queued-banner" role="status">
            <span className="chat-queued-tag">{queueBlocked ? "发送失败" : "待发送"}</span>
            <span className="chat-queued-text" title={queuedMessage.draft}>
              {queuedMessage.draft.trim() || queuedMessage.attachments.map((file) => file.name).join("、")}
            </span>
            <button
              type="button"
              className="text-button"
              disabled={busy || uncertain || hasDraftPayload || preparingAttachments}
              title={hasDraftPayload ? "请先清空当前草稿再编辑待发送消息" : undefined}
              onClick={() => {
                setDraft(queuedMessage.draft);
                setAttachments(queuedMessage.attachments);
                setQueuedMessage(null);
                setQueueBlocked(false);
                textareaRef.current?.focus();
              }}
            >
              编辑
            </button>
            <button
              type="button"
              className="ws-icon-btn xs"
              aria-label="取消排队消息"
              disabled={busy || uncertain}
              onClick={() => {
                setQueuedMessage(null);
                setQueueBlocked(false);
              }}
            >
              <Icon name="close" size={10} />
            </button>
          </div>
        )}
        {activePopupItems && activePopupItems.length > 0 && (
          <div className="chat-command-menu" role="listbox" aria-label="快捷补全">
            {activePopupItems.map((item, idx) => (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={idx === menuIndex}
                className={`chat-command-item${idx === menuIndex ? " active" : ""}`}
                onMouseEnter={() => setMenuIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  item.apply();
                  textareaRef.current?.focus();
                }}
              >
                <span className="chat-command-title">{item.title}</span>
                <span className="chat-command-sub">{item.subtitle}</span>
              </button>
            ))}
          </div>
        )}
        <div
          className={`chat-composer-card${draggingFiles ? " chat-file-drop-active" : ""}`}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = canInteract && !preparingAttachments ? "copy" : "none";
            setDraggingFiles(canInteract && !preparingAttachments);
          }}
          onDragLeave={(event) => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
              setDraggingFiles(false);
            }
          }}
          onDrop={(event) => {
            setDraggingFiles(false);
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            void addAttachments(Array.from(event.dataTransfer.files));
          }}
        >
          <ComposerAttachmentStrip
            attachments={attachments}
            onRemove={(id) => {
              setAttachments((prev) => prev.filter((file) => file.id !== id));
              setAttachmentError(null);
            }}
          />
          {preparingAttachments && <p className="chat-attachment-status" role="status">正在读取附件…</p>}
          {attachmentError && <p className="chat-attachment-status" role="alert">{attachmentError}</p>}
          <textarea
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(event) => {
              const clipboard = event.clipboardData;
              const listed = Array.from(clipboard.files ?? []);
              const files = listed.length ? listed : Array.from(clipboard.items ?? [])
                .map((item) => item.getAsFile())
                .filter((file): file is File => file !== null);
              if (files.length === 0) return;
              event.preventDefault();
              void addAttachments(files);
            }}
            placeholder={
              isLocal
                ? "想问什么都可以。@ 引用文件，/ 输入命令"
                : `向 ${providerLabel(snapshot.thread.provider_id)} 下达任务或提问…`
            }
            maxLength={262144}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (activePopupItems && activePopupItems.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMenuIndex((i) => (i + 1) % activePopupItems.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMenuIndex(
                    (i) => (i - 1 + activePopupItems.length) % activePopupItems.length,
                  );
                  return;
                }
                if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                  e.preventDefault();
                  activePopupItems[menuIndex]?.apply();
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setMentionFiles([]);
                  return;
                }
              }
              if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="chat-composer-bar">
            <div className="chat-composer-controls">
              <ComposerAttachmentPicker
                disabled={!canInteract || preparingAttachments}
                onFiles={(files) => void addAttachments(files)}
              />
              <ComposerVoice key={JSON.stringify([deviceId, threadId])} active={isActive} textareaRef={textareaRef} onInsert={setDraft} />
              {isLocal && (
                <button
                  type="button"
                  className="chat-composer-icon-btn"
                  aria-label="引用文件"
                  title="引用项目文件 (@)"
                  onClick={() => {
                    setDraft((prev) =>
                      prev && !prev.endsWith(" ") && !prev.endsWith("\n")
                        ? `${prev} @`
                        : `${prev}@`,
                    );
                    textareaRef.current?.focus();
                  }}
                >
                  <Icon name="link" size={14} />
                </button>
              )}
              <button
                type="button"
                className={`chat-composer-icon-btn${expandThinking ? " active" : ""}`}
                aria-pressed={expandThinking}
                aria-label="切换思考过程默认展开"
                title={
                  expandThinking
                    ? "当前默认展开思考过程，点击切换为折叠"
                    : "当前默认折叠思考过程，点击切换为展开"
                }
                onClick={toggleExpandThinking}
              >
                <Icon name="sparkles" size={14} />
              </button>
            </div>

            <div className="chat-composer-actions">
              {providerSwitchSupported ? (
                <select
                  className="t3-dock-select"
                  aria-label="切换对话 Agent"
                  value={snapshot.thread.provider_id}
                  disabled={!canSwitchProvider}
                  onChange={(e) => void switchProvider(e.target.value)}
                >
                  <option value="codex">Codex</option>
                  <option value="claude" disabled={!claudeSupported}>
                    Claude{claudeSupported ? "" : "（不可用）"}
                  </option>
                </select>
              ) : (
                <span className="t3-dock-chip">
                  {providerLabel(snapshot.thread.provider_id)}
                </span>
              )}

              {modelsSupported && (
                <select
                  className="t3-dock-select t3-model-select"
                  aria-label="选择模型"
                  value={snapshot.thread.model ?? ""}
                  disabled={!canSwitchModel}
                  onChange={(e) => void switchModel(e.target.value)}
                >
                  <option value="">默认模型</option>
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              )}

              {running && (
                <button
                  type="button"
                  className="chat-circle-btn stop"
                  aria-label="停止"
                  title="停止执行"
                  disabled={busy || !canInteract}
                  onClick={() =>
                    void action(() =>
                      api.threadInterrupt(deviceId, newId(), snapshot.thread.id),
                    )
                  }
                >
                  <Icon name="stop" size={11} />
                </button>
              )}
              {(!running || hasDraftPayload) && (
                <button
                  type="button"
                  className="chat-circle-btn send"
                  aria-label={busy ? "发送中" : running ? "排队发送" : "发送"}
                  title={running ? "当前执行结束后发送 (Enter)" : "发送 (Enter)"}
                  disabled={
                    busy ||
                    !hasDraftPayload ||
                    preparingAttachments ||
                    Boolean(queuedMessage) ||
                    uncertainRun ||
                    uncertain ||
                    !canInteract
                  }
                  onClick={send}
                >
                  <Icon name="send" size={14} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
