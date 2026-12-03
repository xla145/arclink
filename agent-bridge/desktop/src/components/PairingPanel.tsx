import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import QRCode from "qrcode";
import { normalizeError, type Bridge } from "../bridge";
import { controllerBridge, type ControllerBridge } from "../controllerBridge";
import type { BridgeError, PairSession, Snapshot } from "../types";
import { classifyPairedDevice, ErrorBanner } from "./Common";
import { Icon } from "./Icons";

function formatPairCode(raw: string): string {
  const clean = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
  return clean.length > 3 ? `${clean.slice(0, 3)}-${clean.slice(3)}` : clean;
}

function remoteErrorMessage(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return typeof error === "string" ? error : "连接失败，请检查配对码后重试。";
}

const permissionLabels: Record<string, string> = {
  view: "查看 Agent 和进程",
  session: "启动与停止进程",
  task: "发送 Agent 输入",
  approval: "传递审批决定",
};
export interface PairingHandle {
  cancel: () => Promise<void>;
}

export const PairingPanel = forwardRef<
  PairingHandle,
  {
    api: Bridge;
    controllerApi?: ControllerBridge;
    snapshot: Snapshot | null;
    onFinished: () => void;
    onBusyChange: (busy: boolean) => void;
  }
>(function PairingPanel(
  { api, controllerApi, snapshot, onFinished, onBusyChange },
  ref,
) {
  const effectiveController =
    controllerApi ?? (isTauri() ? controllerBridge : null);
  const [mode, setMode] = useState<"host" | "remote">("host");
  const [remotePairText, setRemotePairText] = useState("");
  const [remotePairBusy, setRemotePairBusy] = useState(false);
  const [remotePairError, setRemotePairError] = useState<string | null>(null);
  const [session, setSession] = useState<PairSession | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState<BridgeError | null>(null);
  const [busy, setBusy] = useState(false);
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [codeLoading, setCodeLoading] = useState(false);
  const [permissions, setPermissions] = useState<string[]>([
    "view",
    "session",
    "task",
    "approval",
  ]);
  const invitation = useRef<Promise<PairSession> | null>(null);
  const closing = useRef(false);
  const operation = useRef(false);
  useEffect(() => {
    onBusyChange(busy || remotePairBusy);
  }, [busy, remotePairBusy, onBusyChange]);
  useEffect(() => {
    let live = true;
    invitation.current ??= api.startPairing();
    void invitation.current
      .then(async (value) => {
        if (!live) return;
        setNow(Date.now());
        setSession(value);
        const data = await QRCode.toDataURL(value.qr_payload, {
          width: 240,
          margin: 2,
          errorCorrectionLevel: "M",
          color: { dark: "#111827", light: "#ffffff" },
        });
        if (live && !closing.current) setQr(data);
      })
      .catch((cause) => {
        if (live) setError(normalizeError(cause));
      });
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [api]);
  const seconds = session
    ? Math.max(0, Math.ceil((Date.parse(session.expires_at) - now) / 1000))
    : 120;
  const state =
    snapshot?.pairing.session_id === session?.session_id
      ? snapshot?.pairing
      : null;
  const request = state?.request?.state === "pending" ? state.request : null;
  const finish = useCallback(() => {
    closing.current = true;
    setQr(null);
    setSession(null);
    onFinished();
  }, [onFinished]);
  const cancel = useCallback(async () => {
    if (operation.current || closing.current) return;
    operation.current = true;
    setBusy(true);
    setError(null);
    try {
      // Null cancels the native-owned pending invitation if its response was lost.
      await api.cancelPairing(session?.session_id ?? null);
      finish();
    } catch (cause) {
      setError(normalizeError(cause));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }, [api, finish, session]);
  useImperativeHandle(ref, () => ({ cancel }), [cancel]);
  useEffect(() => {
    if (!session || closing.current) return;
    if (state?.state === "approved") {
      setQr(null);
      const timer = window.setTimeout(finish, 1200);
      return () => window.clearTimeout(timer);
    }
    if (["expired", "cancelled", "rejected"].includes(state?.state ?? "")) {
      finish();
    } else if (seconds === 0) {
      setQr(null); // Never leave an expired QR visible, even if cancellation fails.
      void cancel();
    }
  }, [cancel, finish, seconds, session, state?.state]);
  async function decide(approve: boolean) {
    if (!request || operation.current) return;
    operation.current = true;
    setBusy(true);
    setError(null);
    try {
      if (approve)
        await api.approvePairing(
          request.request_id,
          permissions.filter((permission) =>
            request.permissions.includes(permission),
          ),
        );
      else await api.rejectPairing(request.request_id);
    } catch (cause) {
      setError(normalizeError(cause));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }
  const remotePairReady =
    remotePairText.replace(/[^A-Z0-9]/g, "").length === 6;

  async function handleRemotePair() {
    if (!effectiveController || remotePairBusy || !remotePairReady) return;
    setRemotePairBusy(true);
    setRemotePairError(null);
    try {
      await effectiveController.pairByCode(remotePairText.trim());
      if (session) {
        void api.cancelPairing(session.session_id).catch(() => {});
      }
      setRemotePairText("");
      finish();
    } catch (cause) {
      setRemotePairError(remoteErrorMessage(cause));
    } finally {
      setRemotePairBusy(false);
    }
  }

  return (
    <div className="pairing-content">
      {effectiveController && !request && state?.state !== "approved" && (
        <div
          className="view-tabs pairing-mode-tabs"
          role="tablist"
          aria-label="配对方向"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "host"}
            className={`view-tab ${mode === "host" ? "active" : ""}`}
            onClick={() => setMode("host")}
          >
            配对本机
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "remote"}
            className={`view-tab ${mode === "remote" ? "active" : ""}`}
            onClick={() => {
              setMode("remote");
              setRemotePairError(null);
            }}
          >
            连接远程
          </button>
        </div>
      )}
      {mode === "host" && error && <ErrorBanner error={error} />}
      {state?.state === "approved" ? (
        <div className="pair-success">
          <Icon name="check" size={36} />
          <h2>配对成功</h2>
          <p>设备现在可以连接这台主机。</p>
        </div>
      ) : request ? (
        <>
          <div className="pair-device">
            <span className="device-icon">
              <Icon name={classifyPairedDevice(request.name).icon} size={22} />
            </span>
            <h2>{request.name}</h2>
            <p>
              {classifyPairedDevice(request.name).label}请求连接这台主机
            </p>
          </div>
          <code className="endpoint">{request.device_id}</code>
          <div className="permission-list">
            {request.permissions.map((permission) => (
              <label key={permission}>
                <input
                  type="checkbox"
                  checked={permissions.includes(permission)}
                  disabled={busy || permission === "view"}
                  onChange={(event) =>
                    setPermissions((current) => {
                      const group =
                        permission === "task" || permission === "approval"
                          ? ["task", "approval"]
                          : [permission];
                      return event.target.checked
                        ? [...new Set([...current, ...group])]
                        : current.filter((value) => !group.includes(value));
                    })
                  }
                />
                {permissionLabels[permission] ?? permission}
                {permission === "view" && (
                  <span className="subtle">（必选）</span>
                )}
              </label>
            ))}
          </div>
          <p className="subtle">
            任务与审批通过同一 Agent 输入通道传输，需一并授权。
          </p>
          <div className="dialog-actions">
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => void decide(false)}
            >
              拒绝
            </button>
            <button
              className="button primary"
              disabled={busy || !permissions.includes("view") || seconds === 0}
              onClick={() => void decide(true)}
            >
              {busy ? "处理中…" : "确认配对"}
            </button>
          </div>
        </>
      ) : mode === "remote" && effectiveController ? (
        <div className="pairing-remote-form">
          <p className="pairing-hint">
            在另一台 Mac 点击「生成配对码」，输入 6 位配对码即可连接
          </p>
          <input
            aria-label="输入 6 位配对码"
            className="console-pair-code-input"
            placeholder="ABC-123"
            value={remotePairText}
            onChange={(e) => setRemotePairText(formatPairCode(e.target.value))}
            maxLength={7}
            autoComplete="off"
            spellCheck={false}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleRemotePair();
            }}
          />
          {remotePairError && (
            <div className="console-inline-error" role="alert">
              <Icon name="alert" size={13} />
              <span>{remotePairError}</span>
            </div>
          )}
          <button
            type="button"
            className="button primary full"
            disabled={remotePairBusy || !remotePairReady}
            onClick={() => void handleRemotePair()}
          >
            {remotePairBusy ? "连接中…" : "连接远程 Mac"}
          </button>
        </div>
      ) : (
        <>
          <div className="qr-frame">
            {qr && seconds > 0 ? (
              <img src={qr} width="216" height="216" alt="设备配对二维码" />
            ) : (
              <div className="qr-loading">
                {seconds === 0
                  ? "二维码已过期"
                  : error
                    ? "二维码暂不可用"
                    : "正在生成二维码…"}
              </div>
            )}
          </div>
          <div className="pairing-timer">
            二维码有效期{" "}
            <strong>
              {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
            </strong>
          </div>
          <p className="pairing-hint">手机使用 ArcLink 扫描，或生成配对码给其他 Mac</p>
          {pairCode && (
            <div className="pair-code-display">
              <span className="pair-code">{pairCode}</span>
              <p className="subtle centered">在另一台 Mac 选择「连接远程」输入此码即可，2 分钟有效</p>
            </div>
          )}
          <div className="pairing-actions-row">
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => void cancel()}
            >
              取消配对
            </button>
            {session && seconds > 0 && (
              <button
                className="button primary"
                disabled={codeLoading || !!pairCode}
                onClick={() => {
                  setCodeLoading(true);
                  void api.publishPairCode()
                    .then((result) => { setPairCode(result.code); })
                    .catch((cause) => { setError(normalizeError(cause)); })
                    .finally(() => { setCodeLoading(false); });
                }}
              >
                {codeLoading ? "生成中…" : pairCode ? `配对码: ${pairCode}` : "生成配对码"}
              </button>
            )}
          </div>
          <p className="subtle centered">扫描后仍需在这台主机确认授权</p>
        </>
      )}
    </div>
  );
});
