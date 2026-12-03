import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import type { WorkbenchApi } from "../workbenchApi";

const OUTPUT_RETRY_MS = 500;
const MAX_QUEUED_INPUT = 64 * 1024;
const MAX_WRITE_CHARS = 4096;

type ViewStatus = "opening" | "running" | "closed";

export interface TerminalView {
  clear: () => void;
}

interface TerminalSessionPaneProps {
  api: WorkbenchApi;
  projectId: string;
  script?: string;
  title: string;
  visible: boolean;
  onView: (view: TerminalView | null) => void;
  onSelection: (text: string) => void;
  onRestart: () => void;
}

interface SessionView {
  fit: () => void;
  focus: () => void;
}

function isClosed(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "terminal_closed"
  );
}

function message(error: unknown, fallback: string): string {
  return typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
    ? error.message
    : fallback;
}

export function TerminalSessionPane({
  api,
  projectId,
  script,
  title,
  visible,
  onView,
  onSelection,
  onRestart,
}: TerminalSessionPaneProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<SessionView | null>(null);
  const callbacks = useRef({ onView, onSelection });
  const [status, setStatus] = useState<ViewStatus>("opening");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    callbacks.current = { onView, onSelection };
  }, [onView, onSelection]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const term = new Terminal({
      cols: 80,
      rows: 14,
      cursorBlink: true,
      fontFamily: 'ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace',
      fontSize: 12,
      lineHeight: 1.15,
      scrollback: 2000,
      disableStdin: true,
    });
    const fit = new FitAddon();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const updateTheme = () => {
      const style = getComputedStyle(element);
      term.options.theme = {
        background: style.getPropertyValue("--ws-canvas").trim(),
        foreground: style.getPropertyValue("--fg").trim(),
        cursor: style.getPropertyValue("--accent").trim(),
        selectionBackground: style.getPropertyValue("--accent-soft").trim(),
        brightBlack: media.matches ? "#a2aab7" : "#626d7c",
      };
    };
    updateTheme();
    media.addEventListener("change", updateTheme);
    term.loadAddon(fit);
    term.open(element);

    let disposed = false;
    let sessionId: string | null = null;
    let running = false;
    let queued = "";
    let writing = false;
    let targetSize = { cols: term.cols, rows: term.rows };
    let appliedSize = targetSize;
    let resizing = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let abortRetry: (() => void) | undefined;
    let pendingPaint: (() => void) | undefined;

    function terminate(text: string) {
      running = false;
      queued = "";
      term.options.disableStdin = true;
      setStatus("closed");
      setNotice(text);
    }

    async function paint(text: string | Uint8Array) {
      await new Promise<void>((resolve) => {
        pendingPaint = resolve;
        term.write(text, resolve);
      });
      pendingPaint = undefined;
    }

    async function pull(id: string) {
      let cursor = "0";
      while (!disposed && running) {
        try {
          const result = await api.readTerminal(id, cursor);
          if (disposed || !running) return;
          if (noticeAfterReadFailure) setNotice("");
          noticeAfterReadFailure = false;
          cursor = result.cursor;
          if (result.truncated) {
            term.reset();
            await paint("\r\n[部分历史输出已截断]\r\n");
            if (disposed) return;
          }
          if (result.bytes.length) await paint(Uint8Array.from(result.bytes));
          if (disposed) return;
          if (result.exit) {
            const { code, error, signal } = result.exit;
            terminate(
              error ??
                (signal
                  ? `终端已结束（${signal}）`
                  : `终端已退出（${code ?? "未知"}）`),
            );
            return;
          }
        } catch (error) {
          if (disposed || !running) return;
          if (isClosed(error)) {
            terminate("终端会话已关闭，可重新打开。");
            return;
          }
          noticeAfterReadFailure = true;
          setNotice(message(error, "无法读取终端输出，正在重试…"));
          await new Promise<void>((resolve) => {
            abortRetry = resolve;
            retry = setTimeout(resolve, OUTPUT_RETRY_MS);
          });
          abortRetry = undefined;
        }
      }
    }
    let noticeAfterReadFailure = false;

    async function flushInput() {
      if (writing || !running || !sessionId) return;
      writing = true;
      try {
        while (!disposed && running && queued) {
          let end = Math.min(queued.length, MAX_WRITE_CHARS);
          if (end < queued.length && /[\uD800-\uDBFF]/.test(queued[end - 1]))
            end--;
          const next = queued.slice(0, end);
          queued = queued.slice(end);
          await api.writeTerminal(sessionId, next);
        }
      } catch (error) {
        queued = "";
        if (!disposed && isClosed(error))
          terminate("终端会话已关闭，可重新打开。");
        else if (!disposed) setNotice(message(error, "无法写入终端。"));
      } finally {
        writing = false;
      }
    }

    async function flushSize() {
      if (resizing || !running || !sessionId) return;
      resizing = true;
      try {
        while (!disposed && running && targetSize !== appliedSize) {
          const requested = targetSize;
          await api.resizeTerminal(sessionId, requested.cols, requested.rows);
          appliedSize = requested;
        }
      } catch (error) {
        if (!disposed && isClosed(error))
          terminate("终端会话已关闭，可重新打开。");
        else if (!disposed) setNotice(message(error, "无法调整终端尺寸。"));
      } finally {
        resizing = false;
      }
    }

    const applyFit = () => {
      if (element.clientHeight === 0 || element.clientWidth === 0) return;
      const dimensions = fit.proposeDimensions();
      if (!dimensions) return;
      const cols = Math.max(2, Math.min(512, dimensions.cols));
      const rows = Math.max(2, Math.min(256, dimensions.rows));
      if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows);
      if (targetSize.cols !== cols || targetSize.rows !== rows) {
        targetSize = { cols, rows };
      }
      void flushSize();
    };

    const input = term.onData((data) => {
      if (disposed || !running) return;
      if (queued.length + data.length > MAX_QUEUED_INPUT) {
        setNotice("本次终端输入过长，请分段输入。");
        return;
      }
      queued += data;
      void flushInput();
    });
    const selection = term.onSelectionChange(() => {
      callbacks.current.onSelection(term.getSelection());
    });
    const observer = new ResizeObserver(applyFit);
    observer.observe(element);
    applyFit();
    view.current = { fit: applyFit, focus: () => term.focus() };
    callbacks.current.onView({ clear: () => term.clear() });

    // Defer launch until after an effect replay has disposed the first renderer.
    queueMicrotask(async () => {
      if (disposed) return;
      try {
        appliedSize = targetSize;
        const opened = await api.openTerminal(
          projectId,
          appliedSize.cols,
          appliedSize.rows,
          script,
        );
        if (disposed) {
          void api.closeTerminal(opened.id).catch(() => {});
          return;
        }
        sessionId = opened.id;
        running = true;
        term.options.disableStdin = false;
        setStatus("running");
        void flushSize();
        void pull(opened.id);
      } catch (error) {
        if (!disposed) terminate(message(error, "无法打开终端。"));
      }
    });

    return () => {
      disposed = true;
      running = false;
      if (retry) clearTimeout(retry);
      abortRetry?.();
      pendingPaint?.();
      view.current = null;
      callbacks.current.onView(null);
      observer.disconnect();
      media.removeEventListener("change", updateTheme);
      input.dispose();
      selection.dispose();
      term.dispose();
      if (sessionId) void api.closeTerminal(sessionId).catch(() => {});
    };
  }, [api, projectId, script]);

  useEffect(() => {
    if (visible) {
      view.current?.fit();
      view.current?.focus();
    }
  }, [visible]);

  return (
    <div
      className="ws-terminal-pane"
      role="tabpanel"
      aria-label={title}
      hidden={!visible}
    >
      <div ref={host} className="ws-terminal-surface" />
      {(status === "opening" || notice) && (
        <div className="ws-terminal-notice" role="status">
          <span>{status === "opening" ? "正在启动终端…" : notice}</span>
          {status === "closed" && (
            <button
              type="button"
              className="ws-terminal-action"
              onClick={onRestart}
            >
              重新打开
            </button>
          )}
        </div>
      )}
    </div>
  );
}
