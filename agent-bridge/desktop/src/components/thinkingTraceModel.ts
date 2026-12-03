// T3 Code-inspired grouping and semantic extraction for thinking summaries,
// process commentary, and tool executions inside a managed thread.

import type { ManagedMessage } from "../types";

export type TraceCategory =
  | "thinking"
  | "commentary"
  | "read"
  | "edit"
  | "command"
  | "search"
  | "other";

export interface TraceStep {
  id: string;
  runId: string | null;
  category: TraceCategory;
  title: string;
  detail: string;
  input?: string;
  text: string;
  completed: boolean;
  failed: boolean;
}

export type TimelineItem =
  | { kind: "user"; id: string; message: ManagedMessage }
  | { kind: "assistant"; id: string; message: ManagedMessage }
  | {
      kind: "switch";
      id: string;
      from: string;
      to: string;
    }
  | {
      kind: "trace";
      id: string;
      runId: string | null;
      steps: TraceStep[];
    };

function cleanOneLine(raw: string, max = 96): string {
  const oneLine = raw
    .slice(0, 320)
    .replace(/\s+/g, " ")
    .trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

export function classifyTool(toolName: string): TraceCategory {
  const lower = toolName.toLowerCase();
  if (
    lower.includes("read") ||
    lower.includes("view") ||
    lower.includes("cat") ||
    lower.includes("读取")
  ) {
    return "read";
  }
  if (
    lower.includes("edit") ||
    lower.includes("write") ||
    lower.includes("patch") ||
    lower.includes("filechange") ||
    lower.includes("file_change") ||
    lower.includes("编辑") ||
    lower.includes("写入")
  ) {
    return "edit";
  }
  if (
    lower.includes("bash") ||
    lower.includes("shell") ||
    lower.includes("exec") ||
    lower.includes("command") ||
    lower.includes("run") ||
    lower.includes("命令")
  ) {
    return "command";
  }
  if (
    lower.includes("grep") ||
    lower.includes("find") ||
    lower.includes("search") ||
    lower.includes("glob") ||
    lower.includes("websearch") ||
    lower.includes("搜索")
  ) {
    return "search";
  }
  return "other";
}

function friendlyToolTitle(rawName: string, category: TraceCategory): string {
  const lower = rawName.toLowerCase();
  if (lower === "commandexecution") return "命令执行";
  if (lower === "filechange") return "文件修改";
  if (lower === "websearch") return "网络搜索";
  if (lower === "mcptoolcall") return "MCP 工具";
  if (lower === "dynamictoolcall") return "工具调用";
  if (!rawName || lower === "tool") {
    return category === "command"
      ? "命令执行"
      : category === "read"
        ? "读取文件"
        : category === "edit"
          ? "编辑文件"
          : category === "search"
            ? "搜索"
            : "工具调用";
  }
  return rawName;
}

/** Extract a concise human-readable excerpt (command, file path, query, or first line) from tool text/JSON. */
export function extractToolDetail(rawText: string, title: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return "";

  const unfenced = trimmed
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      return !t.startsWith("```") && !t.startsWith("~~~");
    })
    .join("\n")
    .trim();

  if (unfenced.startsWith("{")) {
    try {
      const parsed = JSON.parse(unfenced) as Record<string, unknown>;
      const priorityKeys = [
        "cmd",
        "command",
        "file_path",
        "filePath",
        "path",
        "pattern",
        "query",
        "queries",
        "url",
        "target",
      ];
      for (const key of priorityKeys) {
        const value = parsed[key];
        if (typeof value === "string" && value.trim()) {
          return cleanOneLine(value);
        }
        if (Array.isArray(value)) {
          const joined = value
            .filter((item): item is string => typeof item === "string")
            .join(" ")
            .trim();
          if (joined) return cleanOneLine(joined);
        }
      }
    } catch {
      // Fall through to first meaningful non-boilerplate line.
    }
  }

  for (const line of unfenced.split("\n")) {
    const t = line.trim();
    if (!t || t === "{" || t === "}" || t === title) continue;
    return cleanOneLine(t);
  }
  return "";
}

export function buildTimelineItems(messages: ManagedMessage[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  let pendingTrace: { id: string; runId: string | null; steps: TraceStep[] } | null =
    null;

  const flushTrace = () => {
    if (pendingTrace && pendingTrace.steps.length > 0) {
      items.push({
        kind: "trace",
        id: pendingTrace.id,
        runId: pendingTrace.runId,
        steps: pendingTrace.steps,
      });
    }
    pendingTrace = null;
  };

  const pushStep = (step: TraceStep) => {
    if (!pendingTrace) {
      pendingTrace = {
        id: `trace:${step.id}`,
        runId: step.runId,
        steps: [step],
      };
    } else {
      pendingTrace.steps.push(step);
    }
  };

  for (const msg of messages) {
    if (msg.content.type === "provider_switch") {
      flushTrace();
      const from = msg.content.from_provider_id ?? "";
      const to = msg.content.to_provider_id ?? "";
      if (from !== to) {
        items.push({ kind: "switch", id: msg.id, from, to });
      }
      continue;
    }

    if (msg.role === "user") {
      flushTrace();
      items.push({ kind: "user", id: msg.id, message: msg });
      continue;
    }

    const text = msg.content.text ?? "";
    const trimmed = text.trim();

    if (msg.role === "summary" || msg.role === "reasoning_summary") {
      // Skip empty placeholder reasoning summary rows (e.g. Codex rs_* before summary arrives).
      if (!trimmed) continue;
      pushStep({
        id: msg.id,
        runId: msg.run_id,
        category: "thinking",
        title: "思考摘要",
        detail: cleanOneLine(trimmed),
        text,
        completed: msg.content.completed ?? true,
        failed: msg.content.failed === true,
      });
      continue;
    }

    if (msg.role === "assistant" && msg.content.phase === "commentary") {
      if (!trimmed) continue;
      pushStep({
        id: msg.id,
        runId: msg.run_id,
        category: "commentary",
        title: "过程说明",
        detail: cleanOneLine(trimmed),
        text,
        completed: msg.content.completed ?? true,
        failed: msg.content.failed === true,
      });
      continue;
    }

    if (msg.role === "tool") {
      const rawName = (msg.content.tool_name ?? "").trim();
      const rawInput = (msg.content.input ?? "").trim();
      const failed = msg.content.failed === true;
      // Skip empty generic placeholder tool rows that carry no name, text, or failure.
      if (
        (!rawName || rawName.toLowerCase() === "tool") &&
        !trimmed &&
        !rawInput &&
        !failed
      ) {
        continue;
      }
      const category = classifyTool(rawName);
      const title = friendlyToolTitle(rawName, category);
      const detail =
        (rawInput ? extractToolDetail(rawInput, title) : "") ||
        extractToolDetail(text, title);
      pushStep({
        id: msg.id,
        runId: msg.run_id,
        category,
        title,
        detail,
        input: rawInput || undefined,
        text,
        completed: msg.content.completed ?? true,
        failed,
      });
      continue;
    }

    flushTrace();
    items.push({ kind: "assistant", id: msg.id, message: msg });
  }

  flushTrace();
  return items;
}

export function summarizeTraceHeader(
  steps: TraceStep[],
  isLiveRun: boolean,
): string {
  const runningStep = [...steps]
    .reverse()
    .find((s) => !s.completed && !s.failed);
  if (isLiveRun && runningStep) {
    if (runningStep.category === "thinking") return "正在思考…";
    if (runningStep.category === "commentary") return "正在分析…";
    return runningStep.detail
      ? `正在执行 ${runningStep.title} · ${runningStep.detail}`
      : `正在执行 ${runningStep.title}…`;
  }

  let thoughts = 0;
  let reads = 0;
  let edits = 0;
  let cmds = 0;
  let searches = 0;
  let others = 0;
  let failures = 0;

  for (const step of steps) {
    if (step.failed) failures += 1;
    switch (step.category) {
      case "thinking":
      case "commentary":
        thoughts += 1;
        break;
      case "read":
        reads += 1;
        break;
      case "edit":
        edits += 1;
        break;
      case "command":
        cmds += 1;
        break;
      case "search":
        searches += 1;
        break;
      default:
        others += 1;
    }
  }

  const parts: string[] = [];
  if (thoughts > 0) parts.push(`${thoughts} 段思考`);
  if (reads > 0) parts.push(`读取 ${reads} 个文件`);
  if (edits > 0) parts.push(`编辑 ${edits} 个文件`);
  if (searches > 0) parts.push(`搜索 ${searches} 次`);
  if (cmds > 0) parts.push(`执行 ${cmds} 条命令`);
  if (others > 0) parts.push(`${others} 项工具`);

  const base = parts.length ? `思考过程 · ${parts.join("、")}` : `思考过程 · ${steps.length} 步`;
  return failures > 0 ? `${base} · ${failures} 失败` : base;
}
