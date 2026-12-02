// ConsoleChat: a self-contained chat panel for one managed thread.
// Each instance retains its own remote identity, cursor and pending-send state.
// Inactive tabs keep state without starting additional long polls.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ControllerBridge } from "../controllerBridge";
import {
  applyThreadReplay,
  UnsupportedThreadSchemaError,
} from "../managedState";
import type { BridgeError, ThreadSnapshot } from "../types";
import { Icon } from "./Icons";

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

function normalizeError(error: unknown): BridgeError {
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string")
    return { code: "code" in error && typeof error.code === "string" ? error.code : "unknown", message: error.message };
  return { code: "unknown", message: typeof error === "string" ? error : "操作失败，请重试。" };
}

export interface ConsoleChatProps {
  api: ControllerBridge;
  deviceId: string;
  threadId: string;
  deviceConnected?: boolean;
  active?: boolean;
  /** Called when the thread title becomes known (for tab label). */
  onTitle?: (title: string) => void;
  /** Called when thread status changes (for tab indicator). */
  onStatus?: (status: string) => void;
}

export function ConsoleChat({ api, deviceId, threadId, deviceConnected = true, active: isActive = true, onTitle, onStatus }: ConsoleChatProps) {
  const [snapshot, setSnapshot] = useState<ThreadSnapshot | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [uncertain, setUncertain] = useState(false);

  const generation = useRef(0);
  const current = useRef<ThreadSnapshot | null>(null);
  const pendingMessage = useRef<{ id: string; text: string } | null>(null);
  const messagesEnd = useRef<HTMLDivElement>(null);
  // Tab label callbacks are presentation, not part of the remote subscription.
  const callbacks = useRef({ onTitle, onStatus });
  useEffect(() => { callbacks.current = { onTitle, onStatus }; }, [onTitle, onStatus]);
  const canInteract = connected && deviceConnected && isActive;

  const running = snapshot?.runs?.some((r) => active(r.status)) ?? false;
  const uncertainRun = snapshot?.runs?.some((r) => r.status === "outcome_unknown") ?? false;

  const publish = useCallback((next: ThreadSnapshot) => {
    current.current = next;
    setSnapshot(next);
    callbacks.current.onTitle?.(next.thread.title);
    callbacks.current.onStatus?.(next.thread.status);
    const pending = pendingMessage.current;
    if (pending && next.messages.some((m) => m.client_message_id === pending.id)) {
      pendingMessage.current = null;
      setUncertain(false);
      setDraft(value => value === pending.text ? "" : value);
    }
  }, []);

  // Reset only when the remote identity changes, never for tab callbacks or reconnects.
  useEffect(() => {
    ++generation.current;
    pendingMessage.current = null;
    setSnapshot(null);
    current.current = null;
    setConnected(false);
    setUncertain(false);
    setBusy(false);
    setDraft("");
    setError(null);
    return () => { ++generation.current; };
  }, [api, deviceId, threadId]);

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
          if (state && latest && BigInt(latest.sequence) >= BigInt(state.sequence)) state = latest;
          const fetchedSnapshot = !state;
          if (!state) state = await api.threadSnapshot(deviceId, threadId);
          if (!valid()) return;
          publish(state);
          if (fetchedSnapshot) { setConnected(true); setError(null); }
          const replay = await api.threadWait(deviceId, state.environment_id, threadId, state.sequence);
          if (!valid()) return;
          const base: ThreadSnapshot =
            current.current && current.current.thread.id === threadId && BigInt(current.current.sequence) >= BigInt(state.sequence)
              ? current.current : state;
          const next: ThreadSnapshot =
            BigInt(base.sequence) > BigInt(replay.sequence) ? base : applyThreadReplay(base, replay);
          state = next;
          publish(next);
          setConnected(true);
          setError(null);
        } catch (cause) {
          if (!valid()) return;
          setConnected(false);
          const failure = normalizeError(cause);
          if (failure.code === "resync_required") { state = null; continue; }
          setError(`${failure.code}: ${failure.message}`);
          if (cause instanceof UnsupportedThreadSchemaError) return;
          await new Promise<void>((r) => { retryTimer = setTimeout(r, 1500); });
          // Resume wait from the last applied durable cursor after transport errors.
        }
      }
    };
    void run();
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); };
  }, [api, deviceId, threadId, deviceConnected, isActive, publish]);

  // Auto-scroll
  useEffect(() => {
    messagesEnd.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [snapshot?.messages.length]);

  const action = useCallback(async (op: () => Promise<unknown>) => {
    if (busy) return;
    const epoch = generation.current;
    setBusy(true);
    setError(null);
    try { await op(); }
    catch (e) { if (generation.current === epoch) setError(normalizeError(e).message); }
    finally { if (generation.current === epoch) setBusy(false); }
  }, [busy]);

  const send = useCallback(async () => {
    if (!snapshot || !draft.trim() || busy || running || uncertainRun || uncertain || !canInteract) return;
    const text = draft;
    const epoch = generation.current;
    const commandId = newId(), messageId = newId();
    pendingMessage.current = { id: messageId, text };
    setBusy(true);
    setError(null);
    try {
      await api.threadSend(deviceId, commandId, snapshot.thread.id, messageId, text, snapshot.thread.revision);
      if (generation.current === epoch) { pendingMessage.current = null; setDraft(value => value === text ? "" : value); }
    } catch (cause) {
      if (generation.current !== epoch) return;
      const failure = normalizeError(cause);
      if (["outcome_unknown", "timeout", "network_error", "disconnected", "protocol_error"].includes(failure.code)) {
        if (!pendingMessage.current) { setUncertain(false); return; }
        setUncertain(true);
      } else { pendingMessage.current = null; }
      setError(failure.message);
    } finally { if (generation.current === epoch) setBusy(false); }
  }, [api, deviceId, snapshot, draft, busy, running, uncertainRun, uncertain, canInteract]);

  if (!snapshot) {
    return (
      <div className="console-chat-loading">
        {!error && <span className="spinner" />}
        <p>{error ? "对话同步失败，正在重试…" : deviceConnected ? "正在同步对话…" : "重新连接中"}</p>
        {error && <div className="console-inline-error" role="alert"><Icon name="alert" size={14} /><span>{error}</span></div>}
      </div>
    );
  }

  return (
    <div className="console-chat-body">
      <div className="console-chat-status-bar">
        <span className="subtle">
          {providerLabel(snapshot.thread.provider_id)} · {canInteract ? statusText(snapshot.thread.status) : "重新连接中"}
        </span>
        {running && (
          <button type="button" className="text-button danger-text" disabled={busy || !canInteract}
            onClick={() => void action(() => api.threadInterrupt(deviceId, newId(), snapshot.thread.id))}>
            停止
          </button>
        )}
      </div>
      <div className="console-messages" aria-live="polite">
        {snapshot.has_older_messages && (
          <button type="button" className="text-button console-load-older" disabled={busy}
            onClick={() => void action(async () => {
              const epoch = generation.current;
              const page = await api.threadHistory(deviceId, snapshot.thread.id, snapshot.messages[0]?.id ?? null);
              if (generation.current !== epoch || current.current?.thread.id !== snapshot.thread.id) return;
              const next = current.current;
              const existing = new Set(next.messages.map((m) => m.id));
              publish({ ...next, messages: [...page.messages.filter((m) => !existing.has(m.id)), ...next.messages], has_older_messages: page.has_more });
            })}>加载更早消息</button>
        )}
        {!snapshot.messages.length && (
          <p className="subtle centered console-chat-empty-hint">
            在下方输入消息，开始与 {providerLabel(snapshot.thread.provider_id)} 协作。
          </p>
        )}
        {snapshot.messages.map((msg) => (
          <article className={`managed-message ${msg.role}`} key={msg.id}>
            <small className="console-msg-author">
              {msg.content.type === "provider_switch"
                ? `${providerLabel(msg.content.from_provider_id ?? "")} → ${providerLabel(msg.content.to_provider_id ?? "")}`
                : msg.role === "user" ? "你"
                : msg.role === "tool" ? (msg.content.tool_name ?? "工具")
                : msg.role === "summary" ? "摘要"
                : msg.content.provider_id ? providerLabel(msg.content.provider_id) : "助手"}
            </small>
            <div>{msg.content.text ?? ""}</div>
            {msg.content.failed === true && <small className="danger-text">执行失败</small>}
          </article>
        ))}
        {snapshot.approvals?.filter((a) => a.state === "pending").map((approval) => (
          <article className="managed-approval" key={approval.id}>
            <strong>需要批准 · {approval.kind}</strong>
            <p>{approval.target}</p>
            <pre>{approval.detail}</pre>
            <div className="managed-actions">
              <button type="button" className="button secondary" disabled={busy || !canInteract}
                onClick={() => void action(() => api.threadApproval(deviceId, newId(), snapshot.thread.id, approval.id, false))}>拒绝</button>
              <button type="button" className="button primary" disabled={busy || !canInteract}
                onClick={() => void action(() => api.threadApproval(deviceId, newId(), snapshot.thread.id, approval.id, true))}>批准</button>
            </div>
          </article>
        ))}
        <div ref={messagesEnd} />
      </div>
      {uncertain && <p role="status" className="subtle console-status-note">发送结果尚未确认，请等待同步。</p>}
      {error && <div className="console-inline-error" role="alert"><Icon name="alert" size={14} /><span>{error}</span></div>}
      <div className="console-composer">
        <textarea rows={1} value={draft} onChange={(e) => setDraft(e.target.value)}
          placeholder={`给 ${providerLabel(snapshot.thread.provider_id)} 发消息…`} maxLength={262144}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }} />
        <button type="button" className="button primary compact"
          disabled={busy || !draft.trim() || running || uncertainRun || uncertain || !canInteract}
          onClick={() => void send()}>{busy ? "发送中" : "发送"}</button>
      </div>
    </div>
  );
}
