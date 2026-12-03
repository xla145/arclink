// T3 Code-inspired Thinking & Work Log Timeline card.
// Groups reasoning summaries, process commentary, and tool executions onto a
// vertical timeline spine that auto-expands while live and collapses cleanly.

import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "./Icons";
import {
  summarizeTraceHeader,
  type TraceCategory,
  type TraceStep,
} from "./thinkingTraceModel";

function categoryIcon(category: TraceCategory) {
  switch (category) {
    case "thinking":
      return "sparkles" as const;
    case "commentary":
      return "chat" as const;
    case "read":
      return "eye" as const;
    case "edit":
      return "edit" as const;
    case "command":
      return "terminal" as const;
    case "search":
      return "search" as const;
    default:
      return "tool" as const;
  }
}

export interface ThinkingTraceProps {
  steps: TraceStep[];
  defaultExpanded: boolean;
  isLiveRun: boolean;
  liveLabel?: string;
  elapsedSecs?: number;
  copiedKey: string | null;
  onCopy: (key: string, value: string) => void;
  renderText: (text: string) => ReactNode;
}

export function ThinkingTrace({
  steps,
  defaultExpanded,
  isLiveRun,
  liveLabel,
  elapsedSecs = 0,
  copiedKey,
  onCopy,
  renderText,
}: ThinkingTraceProps) {
  const hasRunningStep = steps.some((s) => !s.completed && !s.failed);
  const activeTrace = isLiveRun || hasRunningStep;
  const [expanded, setExpanded] = useState(activeTrace || defaultExpanded);
  const [userToggled, setUserToggled] = useState(false);

  // Sync with global preference unless the user explicitly toggled this card.
  useEffect(() => {
    if (!userToggled) {
      setExpanded(activeTrace || defaultExpanded);
    }
  }, [activeTrace, defaultExpanded, userToggled]);

  // Auto-expand when a run becomes actively live.
  useEffect(() => {
    if (activeTrace && !userToggled) {
      setExpanded(true);
    }
  }, [activeTrace, userToggled]);

  const headerTitle = summarizeTraceHeader(steps, activeTrace);
  const failedCount = steps.filter((s) => s.failed).length;

  return (
    <section
      className={`t3-trace-card${activeTrace ? " live" : ""}${failedCount > 0 ? " has-error" : ""}${expanded ? " expanded" : ""}`}
      aria-label="思考与执行过程"
    >
      <button
        type="button"
        className="t3-trace-header"
        aria-expanded={expanded}
        onClick={() => {
          setUserToggled(true);
          setExpanded((v) => !v);
        }}
      >
        <span className="t3-trace-header-inline">
          {activeTrace && (
            <span className="t3-trace-spinner" aria-hidden="true" />
          )}
          <span
            className={`t3-trace-title${activeTrace ? " shimmer" : ""}`}
            title={headerTitle}
          >
            {headerTitle}
          </span>
          {activeTrace && elapsedSecs > 0 && (
            <span className="t3-trace-elapsed">{elapsedSecs}s</span>
          )}
          <span
            className={`t3-trace-chevron${expanded ? " open" : ""}`}
            aria-hidden="true"
          >
            <Icon name="chevron" size={11} />
          </span>
        </span>
      </button>

      {expanded && (
        <div className="t3-trace-rail">
          {steps.map((step) => {
            const isThought =
              step.category === "thinking" || step.category === "commentary";
            const stepCopyKey = `trace:${step.id}`;
            const stepTone = step.failed
              ? "error"
              : !step.completed
                ? "connecting"
                : "online";

            return (
              <div
                className={`t3-trace-node ${isThought ? "thought" : "tool"}${step.failed ? " failed" : ""}`}
                key={step.id}
              >
                <div className="t3-trace-gutter" aria-hidden="true">
                  <span
                    className={`t3-trace-node-icon ${step.category}${!step.completed && !step.failed ? " running" : ""}${step.failed ? " failed" : ""}`}
                  >
                    <Icon name={categoryIcon(step.category)} size={11} />
                  </span>
                  <span className="t3-trace-line" />
                </div>

                <div className="t3-trace-body">
                  {isThought ? (
                    <div className="t3-thought-block">
                      <div className="t3-thought-head">
                        <span className="t3-thought-label">{step.title}</span>
                        {step.text && (
                          <button
                            type="button"
                            className="t3-node-copy"
                            aria-label={`复制${step.title}`}
                            title={`复制${step.title}`}
                            onClick={() => onCopy(stepCopyKey, step.text)}
                          >
                            <Icon
                              name={copiedKey === stepCopyKey ? "check" : "copy"}
                              size={11}
                            />
                          </button>
                        )}
                      </div>
                      <div className="t3-thought-prose">
                        {renderText(step.text)}
                      </div>
                    </div>
                  ) : (
                    <details
                      className={`t3-trace-tool${step.failed ? " failed" : ""}`}
                    >
                      <summary className="t3-trace-tool-summary">
                        <span className={`status-dot ${stepTone}`} />
                        <span className="t3-trace-tool-name">{step.title}</span>
                        {step.detail && (
                          <span
                            className="t3-trace-tool-detail"
                            title={step.detail}
                          >
                            {step.detail}
                          </span>
                        )}
                        {step.failed && (
                          <span className="t3-trace-tool-badge danger-text">
                            失败
                          </span>
                        )}
                        <span
                          className="t3-trace-tool-chevron"
                          aria-hidden="true"
                        >
                          <Icon name="chevron" size={10} />
                        </span>
                      </summary>
                      {(step.text || step.input) && (
                        <div className="chat-tool-body">
                          {step.input && step.input !== step.text && (
                            <div className="t3-tool-cmd">{step.input}</div>
                          )}
                          {step.text && <pre>{step.text}</pre>}
                          <button
                            type="button"
                            className="chat-copy-btn chat-tool-copy"
                            onClick={() =>
                              onCopy(stepCopyKey, step.text || step.input || "")
                            }
                          >
                            <Icon
                              name={copiedKey === stepCopyKey ? "check" : "copy"}
                              size={11}
                            />
                            <span>
                              {copiedKey === stepCopyKey ? "已复制" : "复制"}
                            </span>
                          </button>
                        </div>
                      )}
                    </details>
                  )}
                </div>
              </div>
            );
          })}

          {isLiveRun && (
            <div className="t3-trace-node live-tail" role="status">
              <div className="t3-trace-gutter" aria-hidden="true">
                <span className="t3-trace-live-dot" />
              </div>
              <div className="t3-trace-live-text">
                <span className="t3-trace-title shimmer">
                  {liveLabel ?? "正在思考…"}
                </span>
                {elapsedSecs > 0 && (
                  <span className="t3-trace-elapsed">{elapsedSecs}s</span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
