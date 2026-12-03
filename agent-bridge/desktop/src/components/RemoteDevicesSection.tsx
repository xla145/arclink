// Compact remote-Mac list for the menubar popover's "设备" tab.
// Clicking a remote Mac opens it directly in the standalone Workspace window.

import { useCallback, useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { controllerBridge, type ControllerBridge } from "../controllerBridge";
import type {
  ControllerDevice,
  ControllerDeviceEvent,
  DeviceRelayUpdate,
} from "../controllerTypes";
import { ConfirmDialog } from "./Common";
import { DeviceRelayDialog } from "./DeviceRelayDialog";
import { Icon } from "./Icons";

function statusTone(state: ControllerDevice["state"]): string {
  if (state === "connected") return "online";
  if (state === "connecting") return "connecting";
  if (state === "failed") return "error";
  return "offline";
}

function statusLabel(device: ControllerDevice): string {
  if (device.state === "connected") {
    return device.path_kind === "direct"
      ? "直连"
      : device.path_kind === "relay"
        ? "中继"
        : "在线";
  }
  if (device.state === "connecting") return "连接中";
  if (device.state === "failed") return "连接失败";
  return "离线";
}

function errorMessage(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return typeof error === "string" ? error : "操作失败，请重试。";
}

export function RemoteDevicesSection({
  api,
  onCountChange,
}: {
  api?: ControllerBridge;
  onCountChange?: (count: number) => void;
}) {
  const effectiveApi = api ?? (isTauri() ? controllerBridge : null);
  const [devices, setDevices] = useState<ControllerDevice[]>([]);
  const [relayTarget, setRelayTarget] = useState<ControllerDevice | null>(null);
  const [relayBusy, setRelayBusy] = useState(false);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ControllerDevice | null>(
    null,
  );
  const [removeBusy, setRemoveBusy] = useState(false);

  useEffect(() => {
    onCountChange?.(devices.length);
  }, [devices.length, onCountChange]);

  useEffect(() => {
    if (!effectiveApi) return;
    let cancelled = false;
    const load = async () => {
      try {
        const list = await effectiveApi.listDevices();
        if (!cancelled) setDevices(list);
      } catch {
        // Keep current list on transient errors.
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    let unsub: (() => void) | undefined;
    void effectiveApi
      .subscribe((event: ControllerDeviceEvent) => {
        if (cancelled) return;
        setDevices((prev) =>
          prev.map((d) =>
            d.device_id === event.device_id
              ? {
                  ...d,
                  state: event.state as ControllerDevice["state"],
                  path_kind:
                    (event.path_kind as ControllerDevice["path_kind"]) ??
                    d.path_kind,
                  detail: event.detail ?? d.detail ?? null,
                }
              : d,
          ),
        );
      })
      .then((fn) => {
        if (cancelled) fn();
        else unsub = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      clearInterval(timer);
      unsub?.();
    };
  }, [effectiveApi]);

  const handleSaveRelay = useCallback(
    async (update: DeviceRelayUpdate) => {
      if (!effectiveApi || !relayTarget || relayBusy) return;
      setRelayBusy(true);
      setRelayError(null);
      try {
        const updated = await effectiveApi.updateDeviceRelay(
          relayTarget.device_id,
          update,
        );
        setDevices((prev) =>
          prev.map((d) =>
            d.device_id === updated.device_id
              ? { ...d, relay_url: updated.relay_url, state: updated.state }
              : d,
          ),
        );
        setRelayTarget(null);
      } catch (e) {
        setRelayError(errorMessage(e));
      } finally {
        setRelayBusy(false);
      }
    },
    [effectiveApi, relayBusy, relayTarget],
  );

  const handleRemove = useCallback(async () => {
    if (!effectiveApi || !removeTarget || removeBusy) return;
    setRemoveBusy(true);
    try {
      await effectiveApi.removeDevice(removeTarget.device_id);
      const list = await effectiveApi.listDevices();
      setDevices(list);
      setRemoveTarget(null);
    } finally {
      setRemoveBusy(false);
    }
  }, [effectiveApi, removeBusy, removeTarget]);

  if (!effectiveApi || devices.length === 0) return null;

  return (
    <section className="panel">
      <div className="section-head">
        <h2>远程 Mac</h2>
        <span className="subtle">{devices.length} 台</span>
      </div>

      <div className="device-list">
        {devices.map((d) => (
          <div className="device-card remote-device-card" key={d.device_id}>
            <button
              type="button"
              className="remote-device-open"
              title={`在工作台打开 ${d.name}`}
              onClick={() => void effectiveApi.openWorkspace(d.device_id)}
            >
              <span className="device-icon">
                <Icon name="laptop" size={15} />
              </span>
              <div className="device-info">
                <div className="name" title={d.name}>
                  {d.name}
                </div>
                <div className="device-meta">
                  <span className={`status-dot ${statusTone(d.state)}`} />
                  {statusLabel(d)}
                </div>
              </div>
            </button>
            <button
              type="button"
              className="icon-button revoke-button"
              aria-label={`中继设置 ${d.name}`}
              title="中继设置"
              onClick={() => {
                setRelayError(null);
                setRelayTarget(d);
              }}
            >
              <Icon name="settings" size={12} />
            </button>
            <button
              type="button"
              className="icon-button revoke-button"
              aria-label={`移除 ${d.name}`}
              title="移除远程设备"
              onClick={() => setRemoveTarget(d)}
            >
              <Icon name="close" size={12} />
            </button>
          </div>
        ))}
      </div>

      {relayTarget && (
        <DeviceRelayDialog
          device={relayTarget}
          busy={relayBusy}
          error={relayError}
          onSave={handleSaveRelay}
          onCancel={() => {
            setRelayTarget(null);
            setRelayError(null);
          }}
        />
      )}

      {removeTarget && (
        <ConfirmDialog
          title="移除远程设备"
          confirm="移除"
          busy={removeBusy}
          onCancel={() => setRemoveTarget(null)}
          onConfirm={() => void handleRemove()}
        >
          <p>
            确定移除 <strong>{removeTarget.name}</strong>？
          </p>
          <p>移除后将断开连接，需要重新配对才能继续使用。</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
