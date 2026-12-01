import { useCallback, useEffect, useRef, useState } from "react";
import { controllerBridge, type ControllerBridge } from "../controllerBridge";
import {
  applyThreadReplay,
  UnsupportedThreadSchemaError,
} from "../managedState";
import type { ControllerDevice, ControllerDeviceEvent } from "../controllerTypes";
import type {
  BridgeError,
  ManagedProject,
  ManagedThread,
  ThreadSnapshot,
} from "../types";
import { Icon } from "./Icons";
import { EmptyState } from "./Common";

const newId = () => crypto.randomUUID();
const providerLabel = (p: string) =>
  p === "claude" ? "Claude" : p === "codex" ? "Codex" : p;
const active = (s: string) =>
  ["queued", "starting", "running", "waiting_approval"].includes(s);
const statusText = (s: string) =>
  ({
    active: "进行中",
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

export function ConsoleView({ api = controllerBridge }: { api?: ControllerBridge }) {
  // --- state ---
  const [devices, setDevices] = useState<ControllerDevice[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [projects, setProjects] = useState<ManagedProject[]>([]);
  const [projectId, setProjectId] = useState("");
  const [threads, setThreads] = useState<ManagedThread[]>([]);
  const [threadId, setThreadId] = useState("");
  const [snapshot, setSnapshot] = useState<ThreadSnapshot | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [pairMode, setPairMode] = useState<"code" | "json">("code");
  const [pairText, setPairText] = useState("");
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectPath, setNewProjectPath] = useState("");
  const [newThreadTitle, setNewThreadTitle] = useState("");
  const [newThreadProvider, setNewThreadProvider] = useState("codex");
  const [claudeSupported, setClaudeSupported] = useState(false);

  const generation = useRef(0);
  const current = useRef<ThreadSnapshot | null>(null);
  const pendingMessage = useRef<string | null>(null);
  const messagesEnd = useRef<HTMLDivElement>(null);

  const selection = useRef({ deviceId, projectId, threadId });
  selection.current = { deviceId, projectId, threadId };
  const threadOwner = useRef<{ deviceId: string; projectId: string } | null>(null);
  const running = snapshot?.runs?.some((r) => active(r.status)) ?? false;
  const uncertainRun = snapshot?.runs?.some((r) => r.status === "outcome_unknown") ?? false;

  const publish = (next: ThreadSnapshot) => {
    current.current = next;
    setSnapshot(next);
    if (pendingMessage.current && next.messages.some((m) => m.client_message_id === pendingMessage.current)) {
      pendingMessage.current = null;
      setUncertain(false);
      setDraft("");
    }
  };

  // --- load devices ---
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const list = await api.listDevices();
        if (!cancelled) {
          setDevices(list);
          setDeviceId((prev) => list.some((d) => d.device_id === prev) ? prev : list[0]?.device_id ?? "");
        }
      } catch (e) { if (!cancelled) setError(normalizeError(e).message); }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    // Subscribe to state events for real-time updates.
    let unsub: (() => void) | undefined;
    void api.subscribe((event: ControllerDeviceEvent) => {
      setDevices((prev) =>
        prev.map((d) =>
          d.device_id === event.device_id
            ? { ...d, state: event.state as ControllerDevice["state"], path_kind: (event.path_kind as ControllerDevice["path_kind"]) ?? d.path_kind }
            : d,
        ),
      );
    }).then((fn) => { if (cancelled) fn(); else unsub = fn; });
    return () => { cancelled = true; clearInterval(timer); unsub?.(); };
  }, [api]);

  // --- load projects when device changes ---
  useEffect(() => {
    let cancelled = false;
    setProjects([]);
    setProjectId("");
    setClaudeSupported(false);
    setNewThreadProvider("codex");
    if (!deviceId) return;
    const load = async () => {
      try {
        const list = await api.listProjects(deviceId);
        if (!cancelled) {
          setProjects(list);
          setProjectId((prev) => list.some((p) => p.id === prev) ? prev : list[0]?.id ?? "");
        }
      } catch (e) { if (!cancelled) setError(normalizeError(e).message); }
    };
    void load();
    // Check environment capabilities.
    void api.describeEnvironment(deviceId).then((env) => { if (!cancelled) setClaudeSupported(env.capabilities.includes("managed_claude_v1")); }).catch(() => {});
    const timer = setInterval(() => void load(), 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [api, deviceId]);

  // --- load threads when project changes ---
  useEffect(() => {
    let cancelled = false;
    setThreads([]);
    setThreadId("");
    if (!projectId || !deviceId) return;
    const load = async () => {
      try {
        const list = await api.listThreads(deviceId, projectId);
        if (!cancelled) setThreads(list);
      } catch (e) { if (!cancelled) setError(normalizeError(e).message); }
    };
    void load();
    const timer = setInterval(() => void load(), 3000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [api, deviceId, projectId]);

  // --- thread sync loop ---
  useEffect(() => {
    const epoch = ++generation.current;
    pendingMessage.current = null;
    setSnapshot(null);
    current.current = null;
    setConnected(false);
    setUncertain(false);
    setDraft("");
    setError(null);
    if (!threadId || !deviceId || threadOwner.current?.deviceId !== deviceId || threadOwner.current?.projectId !== projectId) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const valid = () => !cancelled && generation.current === epoch;
    const run = async () => {
      let state: ThreadSnapshot | null = null;
      while (valid()) {
        try {
          if (!state) state = await api.threadSnapshot(deviceId, threadId);
          if (!valid()) return;
          publish(state);
          setConnected(true);
          const replay = await api.threadWait(deviceId, state.environment_id, threadId, state.sequence);
          if (!valid()) return;
          const base: ThreadSnapshot = current.current && current.current.thread.id === threadId && BigInt(current.current.sequence) >= BigInt(state.sequence) ? current.current : state;
          const next: ThreadSnapshot = BigInt(base.sequence) > BigInt(replay.sequence) ? base : applyThreadReplay(base, replay);
          state = next;
          publish(next);
          setError(null);
        } catch (cause) {
          if (!valid()) return;
          setConnected(false);
          const failure = normalizeError(cause);
          if (failure.code === "resync_required") { state = null; continue; }
          setError(failure.message);
          if (cause instanceof UnsupportedThreadSchemaError) return;
          await new Promise<void>((r) => { retryTimer = setTimeout(r, 1500); });
          state = null;
        }
      }
    };
    void run();
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); };
  }, [api, deviceId, projectId, threadId]);

  // Auto-scroll to bottom.
  useEffect(() => {
    messagesEnd.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [snapshot?.messages.length]);

  // --- actions ---
  const action = useCallback(async (op: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await op(); } catch (e) { setError(normalizeError(e).message); } finally { setBusy(false); }
  }, [busy]);

  const send = useCallback(async () => {
    if (!snapshot || !draft.trim() || busy || running || uncertainRun || uncertain || !connected) return;
    const text = draft;
    const epoch = generation.current;
    const commandId = newId(), messageId = newId();
    pendingMessage.current = messageId;
    setBusy(true);
    setError(null);
    try {
      await api.threadSend(deviceId, commandId, snapshot.thread.id, messageId, text, snapshot.thread.revision);
      if (generation.current === epoch) { pendingMessage.current = null; setDraft(""); }
    } catch (cause) {
      if (generation.current !== epoch) return;
      const failure = normalizeError(cause);
      if (["outcome_unknown", "timeout", "network_error", "disconnected"].includes(failure.code)) {
        setUncertain(true);
      } else {
        pendingMessage.current = null;
      }
      setError(failure.message);
    } finally { setBusy(false); }
  }, [api, deviceId, snapshot, draft, busy, running, uncertainRun, uncertain, connected]);

  const doPair = useCallback(async () => {
    if (pairBusy || !pairText.trim()) return;
    setPairBusy(true);
    setPairError(null);
    try {
      if (pairMode === "code") {
        await api.pairByCode(pairText.trim());
      } else {
        await api.pair(pairText.trim());
      }
      setPairText("");
      setPairing(false);
      const list = await api.listDevices();
      setDevices(list);
      setDeviceId(list[list.length - 1]?.device_id ?? "");
    } catch (e) {
      setPairError(normalizeError(e).message);
    } finally { setPairBusy(false); }
  }, [api, pairText, pairBusy, pairMode]);

  // --- render ---
  return (
    <div className="console-layout">
      {/* Left panel: devices + projects */}
      <aside className="console-left">
        <div className="section-head">
          <h2>远程设备</h2>
          <button className="text-button" onClick={() => { setPairing(true); setPairError(null); }}>+ 配对</button>
        </div>
        {pairing && (
          <div className="console-pair">
            <div className="console-pair-tabs">
              <button className={`view-tab ${pairMode === "code" ? "active" : ""}`} onClick={() => setPairMode("code")}>配对码</button>
              <button className={`view-tab ${pairMode === "json" ? "active" : ""}`} onClick={() => setPairMode("json")}>JSON</button>
            </div>
            {pairMode === "code" ? (
              <input
                className="console-pair-code-input"
                placeholder="输入配对码，如 ABC-123"
                value={pairText}
                onChange={(e) => setPairText(e.target.value.toUpperCase())}
                maxLength={7}
                autoFocus
                onKeyDown={(e) => { if (e.key === "Enter") void doPair(); }}
              />
            ) : (
              <textarea
                placeholder="粘贴邀请 JSON…"
                value={pairText}
                onChange={(e) => setPairText(e.target.value)}
                rows={4}
              />
            )}
            <div className="console-pair-actions">
              <button className="button secondary" onClick={() => { setPairing(false); setPairText(""); setPairError(null); }} disabled={pairBusy}>取消</button>
              <button className="button primary" onClick={() => void doPair()} disabled={pairBusy || !pairText.trim()}>
                {pairBusy ? "配对中…" : "配对"}
              </button>
            </div>
            {pairError && <p className="danger-text">{pairError}</p>}
          </div>
        )}
        <div className="console-device-list">
          {devices.map((d) => (
            <div
              key={d.device_id}
              className={`console-device-row ${deviceId === d.device_id ? "active" : ""}`}
            >
              <button className="console-device-select" onClick={() => setDeviceId(d.device_id)}>

              <span className={`status-dot ${d.state === "connected" ? "online" : d.state === "connecting" ? "connecting" : "offline"}`} />
              <div className="console-device-info">
                <span className="name">{d.name}</span>
                <small>
                  {d.state === "connected" ? (d.path_kind === "direct" ? "直连" : d.path_kind === "relay" ? "中继" : "在线") : d.state === "connecting" ? "连接中" : "离线"}
                </small>
              </div>
              </button>
              <button
                className="icon-button revoke-button"
                aria-label={`移除 ${d.name}`}
                onClick={(e) => { e.stopPropagation(); void action(() => api.removeDevice(d.device_id)); }}
              >
                <Icon name="close" size={11} />
              </button>
            </div>
          ))}
          {!devices.length && !pairing && (
            <p className="subtle">配对远程 Mac，从这里控制其上的 Agent。</p>
          )}
        </div>

        {deviceId && (
          <>
            <div className="section-head">
              <h2>项目</h2>
              <button className="text-button" onClick={() => setCreatingProject((v) => !v)}>添加</button>
            </div>
            {creatingProject && (
              <form className="managed-form" onSubmit={(e) => {
                e.preventDefault();
                void action(async () => {
                  const created = await api.createProject(deviceId, newId(), newProjectPath.trim(), newProjectName.trim());
                  const updated = await api.listProjects(deviceId);
                  if (selection.current.deviceId !== deviceId) return;
                  setProjects(updated);
                  setProjectId(created.id);
                  setCreatingProject(false);
                  setNewProjectName("");
                  setNewProjectPath("");
                });
              }}>
                <label>名称<input value={newProjectName} onChange={(e) => setNewProjectName(e.target.value)} required maxLength={128} /></label>
                <label>路径<input value={newProjectPath} onChange={(e) => setNewProjectPath(e.target.value)} placeholder="/Users/…/project" required /></label>
                <button className="button primary" disabled={busy}>创建</button>
              </form>
            )}
            {projects.map((p) => (
              <button key={p.id} className={`managed-row ${projectId === p.id ? "active" : ""}`} onClick={() => setProjectId(p.id)}>
                {p.name}
              </button>
            ))}
            {!projects.length && <p className="subtle">这台 Mac 上还没有共享项目。</p>}
          </>
        )}
      </aside>

      {/* Middle panel: thread list */}
      <div className="console-middle">
        {projectId && deviceId ? (
          <>
            <div className="section-head">
              <h2>对话</h2>
            </div>
            <form className="managed-form" onSubmit={(e) => {
              e.preventDefault();
              void action(async () => {
                const created = await api.createThread(deviceId, newId(), projectId, newThreadProvider, newThreadTitle.trim() || "新对话");
                const updated = await api.listThreads(deviceId, projectId);
                if (selection.current.deviceId !== deviceId || selection.current.projectId !== projectId) return;
                setThreads(updated);
                threadOwner.current = { deviceId, projectId };
                setThreadId(created.id);
                setNewThreadTitle("");
              });
            }}>
              <select value={newThreadProvider} onChange={(e) => setNewThreadProvider(e.target.value)}>
                <option value="codex">Codex</option>
                <option value="claude" disabled={!claudeSupported}>Claude{claudeSupported ? "" : "（需更新）"}</option>
              </select>
              <input value={newThreadTitle} onChange={(e) => setNewThreadTitle(e.target.value)} placeholder="对话标题" maxLength={128} />
              <button className="button secondary" disabled={busy}>新建</button>
            </form>
            <div className="console-thread-list">
              {threads.map((t) => (
                <button
                  key={t.id}
                  className={`managed-row ${threadId === t.id ? "active" : ""}`}
                  onClick={() => { threadOwner.current = { deviceId, projectId }; setThreadId(t.id); }}
                >
                  <span>{t.title}</span>
                  <small>{providerLabel(t.provider_id)} · {statusText(t.status)}</small>
                </button>
              ))}
              {!threads.length && <p className="subtle">选择的项目还没有对话。</p>}
            </div>
          </>
        ) : (
          <div className="console-empty-middle">
            <p className="subtle">{deviceId ? "选择一个项目" : "选择一台远程设备"}</p>
          </div>
        )}
      </div>

      {/* Right panel: chat / terminal */}
      <section className="console-right">
        {snapshot ? (
          <>
            <div className="console-chat-header">
              <h2>{snapshot.thread.title}</h2>
              <span className="subtle">{providerLabel(snapshot.thread.provider_id)} · {connected ? statusText(snapshot.thread.status) : "重新连接中"}</span>
              {running && (
                <button className="text-button" disabled={busy || !connected} onClick={() => void action(() => api.threadInterrupt(deviceId, newId(), snapshot.thread.id))}>
                  停止执行
                </button>
              )}
            </div>
            <div className="console-messages" aria-live="polite">
              {snapshot.has_older_messages && (
                <button className="text-button" disabled={busy} onClick={() => void action(async () => {
                  const page = await api.threadHistory(deviceId, snapshot.thread.id, snapshot.messages[0]?.id ?? null);
                  if (selection.current.deviceId !== deviceId || current.current?.thread.id !== snapshot.thread.id) return;
                  const next = current.current;
                  const existing = new Set(next.messages.map((m) => m.id));
                  publish({ ...next, messages: [...page.messages.filter((m) => !existing.has(m.id)), ...next.messages], has_older_messages: page.has_more });
                })}>加载更早消息</button>
              )}
              {snapshot.messages.map((msg) => (
                <article className={`managed-message ${msg.role}`} key={msg.id}>
                  <small>
                    {msg.content.type === "provider_switch"
                      ? `${providerLabel(msg.content.from_provider_id ?? "")} → ${providerLabel(msg.content.to_provider_id ?? "")}`
                      : msg.role === "user" ? "你" : msg.role === "tool" ? (msg.content.tool_name ?? "工具") : msg.role === "summary" ? "摘要" : (msg.content.provider_id ? providerLabel(msg.content.provider_id) : "助手")}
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
                    <button className="button secondary" disabled={busy || !connected} onClick={() => void action(() => api.threadApproval(deviceId, newId(), snapshot.thread.id, approval.id, false))}>拒绝</button>
                    <button className="button primary" disabled={busy || !connected} onClick={() => void action(() => api.threadApproval(deviceId, newId(), snapshot.thread.id, approval.id, true))}>批准</button>
                  </div>
                </article>
              ))}
              <div ref={messagesEnd} />
            </div>
            {uncertain && <p role="status" className="subtle">发送结果尚未确认，请等待同步。</p>}
            <div className="console-composer">
              <textarea
                aria-label="远程对话消息"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={`给 ${providerLabel(snapshot.thread.provider_id)} 发消息…`}
                maxLength={262144}
                onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }}
              />
              <button className="button primary" disabled={busy || !draft.trim() || running || uncertainRun || uncertain || !connected} onClick={() => void send()}>
                {busy ? "处理中…" : "发送"}
              </button>
            </div>
          </>
        ) : (
          <div className="console-empty-right">
            {threadId ? (
              <div className="loading-state"><span className="spinner" /><p>正在同步对话…</p></div>
            ) : (
              <EmptyState title="选择或新建对话" description="从中栏选择一个对话，或新建一个开始与远程 Agent 交流。" icon="terminal" />
            )}
          </div>
        )}
        {error && <p className="danger-text console-error" role="alert">{error}</p>}
      </section>
    </div>
  );
}
