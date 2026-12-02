import { useEffect, useState } from "react";
import type { ControllerDevice, DeviceRelayUpdate } from "../controllerTypes";

interface DeviceRelayDialogProps {
  device: ControllerDevice;
  busy: boolean;
  error: string | null;
  onSave: (update: DeviceRelayUpdate) => Promise<void>;
  onCancel: () => void;
}

export function DeviceRelayDialog({
  device,
  busy,
  error,
  onSave,
  onCancel,
}: DeviceRelayDialogProps) {
  const [relayUrl, setRelayUrl] = useState(device.relay_url ?? "");
  const [accessKey, setAccessKey] = useState("");

  useEffect(() => {
    setRelayUrl(device.relay_url ?? "");
    setAccessKey("");
  }, [device.device_id, device.relay_url]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onCancel]);

  const submitManual = () => {
    const trimmedUrl = relayUrl.trim();
    const trimmedKey = accessKey.trim();
    void onSave({
      relay_url: trimmedUrl || null,
      relay_access_key: trimmedUrl ? (trimmedKey || null) : null,
      use_local_relay: false,
    });
  };

  const syncLocal = () => {
    void onSave({
      relay_url: null,
      relay_access_key: null,
      use_local_relay: true,
    });
  };

  return (
    <div
      className="dialog-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        className="dialog-box relay-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`中继设置 · ${device.name}`}
      >
        <form
          className="relay-dialog-form"
          onSubmit={(event) => {
            event.preventDefault();
            submitManual();
          }}
        >
          <h2>中继设置 · {device.name}</h2>
          <p className="subtle relay-dialog-current">
            当前中继：{device.relay_url ?? "默认公网中继"}
          </p>

          <button
            type="button"
            className="button secondary full"
            disabled={busy}
            onClick={syncLocal}
          >
            {busy ? "正在同步…" : "同步本机私有中继配置并重连"}
          </button>

          <div className="field">
            <label htmlFor="device-relay-url">中继地址（HTTPS）</label>
            <input
              id="device-relay-url"
              type="url"
              value={relayUrl}
              onChange={(event) => setRelayUrl(event.target.value)}
              placeholder="留空恢复默认公网中继，例如 https://47.121.193.181"
              maxLength={512}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
            />
          </div>

          <div className="field">
            <label htmlFor="device-relay-key">访问密钥</label>
            <input
              id="device-relay-key"
              type="password"
              value={accessKey}
              onChange={(event) => setAccessKey(event.target.value)}
              placeholder="留空保持现有密钥（不修改）"
              maxLength={256}
              autoComplete="off"
              disabled={busy || !relayUrl.trim()}
            />
          </div>

          {error && (
            <p className="relay-dialog-error" role="alert">
              {error}
            </p>
          )}

          <div className="dialog-actions">
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={onCancel}
            >
              取消
            </button>
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? "保存中…" : "保存并重连"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
