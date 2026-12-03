import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Icon } from "./Icons";
import "./composerVoice.css";

interface VoiceStatus {
  phase:
    | "requesting"
    | "recording"
    | "transcribing"
    | "complete"
    | "cancelled"
    | "failed";
  text?: string | null;
  error?: string | null;
}

type VoiceAction = "start" | "status" | "stop" | "cancel";
type VoiceRequest = (
  token: string,
  action: VoiceAction,
) => Promise<VoiceStatus>;

function requestVoice(
  token: string,
  action: VoiceAction,
): Promise<VoiceStatus> {
  return invoke("voice_input", { token, action });
}

interface Recording {
  token: string;
  draft: string;
  start: number;
  end: number;
  stopped: boolean;
}

interface ComposerVoiceProps {
  active: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onInsert: (nextDraft: string) => void;
  request?: VoiceRequest;
}

export function ComposerVoice({
  active,
  textareaRef,
  onInsert,
  request = requestVoice,
}: ComposerVoiceProps) {
  const [phase, setPhase] = useState<VoiceStatus["phase"]>("cancelled");
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const microphone = useRef<HTMLButtonElement>(null);
  const recording = useRef<Recording | null>(null);
  const poll = useRef<ReturnType<typeof setTimeout> | null>(null);
  const insertRef = useRef(onInsert);
  insertRef.current = onInsert;
  const available = request !== requestVoice || isTauri();

  useLayoutEffect(() => {
    setPhase("cancelled");
    setError(null);
    const hide = () => {
      if (document.visibilityState === "hidden") cancel(false);
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      if (poll.current !== null) clearTimeout(poll.current);
      const current = recording.current;
      recording.current = null;
      if (current) void request(current.token, "cancel").catch(() => {});
    };
  }, [active, request]);

  useEffect(() => {
    if (phase !== "complete") return;
    const timer = setTimeout(() => setPhase("cancelled"), 3000);
    return () => clearTimeout(timer);
  }, [phase]);

  function canRestoreFocus(input: HTMLElement) {
    const focused = document.activeElement;
    return (
      !input.closest("[hidden], [inert]") &&
      !document.querySelector('[aria-modal="true"]') &&
      (focused === input ||
        focused === document.body ||
        root.current?.contains(focused))
    );
  }

  function update(current: Recording, result: VoiceStatus) {
    if (recording.current !== current) return;
    if (poll.current !== null) clearTimeout(poll.current);
    setPhase(result.phase);
    if (
      result.phase === "requesting" ||
      result.phase === "recording" ||
      result.phase === "transcribing"
    ) {
      poll.current = setTimeout(() => void run(current, "status"), 250);
      return;
    }

    recording.current = null;
    void request(current.token, "cancel").catch(() => {});
    if (result.phase === "failed") {
      setError(result.error ?? "本机语音识别失败，请重试。");
    } else if (result.phase === "complete") {
      const input = textareaRef.current;
      const spoken = result.text?.trim();
      if (!input || !spoken) {
        setPhase("failed");
        setError(input ? "没有识别到语音，请重试。" : "当前对话的草稿已关闭。");
        return;
      }
      const draft = input.value;
      const start =
        draft === current.draft ? current.start : input.selectionStart;
      const end = draft === current.draft ? current.end : start;
      const prefix = draft.slice(0, start);
      const suffix = draft.slice(end);
      const separator = (left: string, right: string) =>
        /[a-z0-9]$/i.test(left) && /^[a-z0-9]/i.test(right) ? " " : "";
      const insertion =
        separator(prefix, spoken) + spoken + separator(spoken, suffix);
      const nextDraft = prefix + insertion + suffix;
      insertRef.current(nextDraft);
      requestAnimationFrame(() => {
        if (
          textareaRef.current !== input ||
          !input.isConnected ||
          input.value !== nextDraft ||
          !canRestoreFocus(input)
        )
          return;
        input.focus();
        input.setSelectionRange(
          start + insertion.length,
          start + insertion.length,
        );
      });
    }
  }

  async function run(current: Recording, action: VoiceAction) {
    try {
      const result = await request(current.token, action);
      if (recording.current !== current) {
        if (action === "start")
          void request(current.token, "cancel").catch(() => {});
        return;
      }
      // A stale status response may arrive after the user has requested stop.
      if (
        current.stopped &&
        action === "status" &&
        result.phase === "recording"
      )
        return;
      update(current, result);
    } catch (cause) {
      if (recording.current !== current) return;
      recording.current = null;
      setPhase("failed");
      setError(typeof cause === "string" ? cause : "无法访问本机语音输入。");
      void request(current.token, "cancel").catch(() => {});
    }
  }

  function start() {
    const input = textareaRef.current;
    if (!available || !active || recording.current || !input) return;
    const current: Recording = {
      token: crypto.randomUUID(),
      draft: input.value,
      start: input.selectionStart,
      end: input.selectionEnd,
      stopped: false,
    };
    recording.current = current;
    setError(null);
    setPhase("requesting");
    void run(current, "start");
  }

  function stop() {
    const current = recording.current;
    if (!current || current.stopped) return;
    current.stopped = true;
    if (poll.current !== null) clearTimeout(poll.current);
    setPhase("transcribing");
    void run(current, "stop");
  }

  function cancel(restoreFocus: boolean) {
    const current = recording.current;
    if (!current) return;
    if (poll.current !== null) clearTimeout(poll.current);
    recording.current = null;
    setPhase("cancelled");
    void request(current.token, "cancel").catch(() => {});
    if (restoreFocus) {
      requestAnimationFrame(() => {
        const button = microphone.current;
        if (button && canRestoreFocus(button)) button.focus();
      });
    }
  }

  const pending =
    phase === "requesting" || phase === "recording" || phase === "transcribing";
  return (
    <div ref={root} className="chat-voice">
      <button
        ref={microphone}
        type="button"
        className={`chat-composer-icon-btn${phase === "recording" ? " active" : ""}`}
        aria-label={phase === "recording" ? "停止录音并转写" : "语音输入"}
        title={
          available
            ? phase === "recording"
              ? "停止录音并转写"
              : "语音输入"
            : "在桌面客户端使用本机语音输入"
        }
        disabled={
          !available ||
          !active ||
          phase === "requesting" ||
          phase === "transcribing"
        }
        onMouseDown={(event) => event.preventDefault()}
        onClick={phase === "recording" ? stop : start}
      >
        <Icon name={phase === "recording" ? "stop" : "microphone"} size={14} />
      </button>
      {pending && (
        <span className="chat-voice-status">
          <span role="status">
            {phase === "requesting"
              ? "等待权限"
              : phase === "recording"
                ? "正在录音"
                : "正在转写"}
          </span>
          <button
            type="button"
            className="chat-composer-icon-btn"
            aria-label="取消语音输入"
            onClick={() => cancel(true)}
          >
            <Icon name="close" size={12} />
          </button>
        </span>
      )}
      {phase === "complete" && (
        <span className="chat-voice-status" role="status">
          已填入草稿
        </span>
      )}
      {error && (
        <span className="chat-voice-error" role="alert">
          {error}
          <button
            type="button"
            className="chat-composer-icon-btn"
            aria-label="关闭语音提示"
            onClick={() => setError(null)}
          >
            <Icon name="close" size={12} />
          </button>
        </span>
      )}
    </div>
  );
}
