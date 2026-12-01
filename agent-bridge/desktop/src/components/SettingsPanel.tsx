import { useEffect, useState, type ReactNode } from "react";
import { normalizeError, type Bridge } from "../bridge";
import type {
  AppSettings,
  BridgeError,
  KeepAwakeStatus,
  NetworkSettings,
  Snapshot,
} from "../types";
import { ErrorBanner } from "./Common";

export function SettingsPanel({
  api,
  snapshot,
  onExit,
  onSaved,
  onLogs,
  application,
}: {
  api: Bridge;
  snapshot: Snapshot;
  onExit: () => void;
  onSaved: () => void;
  onLogs: () => void;
  application?: ReactNode;
}) {
  const [settings, setSettings] = useState<AppSettings>(snapshot.settings);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [awake, setAwake] = useState<KeepAwakeStatus | null>(null);
  const [awakeLoading, setAwakeLoading] = useState(true);
  const [relay, setRelay] = useState<NetworkSettings | null>(null);
  const [relayUrl, setRelayUrl] = useState("");
  const [relayKey, setRelayKey] = useState("");
  const [relayEnabled, setRelayEnabled] = useState(false);
  const [relaySaving, setRelaySaving] = useState(false);
  const [relaySaved, setRelaySaved] = useState(false);
  const [relayLoading, setRelayLoading] = useState(true);
  const [relayReadFailed, setRelayReadFailed] = useState(false);
  const [relayReload, setRelayReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<BridgeError | null>(null);
  useEffect(() => {
    let live = true;
    void api
      .getAutostart()
      .then((status) => {
        if (live) setAutostart(status.enabled);
      })
      .catch((cause) => {
        if (live) setError(normalizeError(cause));
      });
    const readAwake = () => {
      setAwakeLoading(true);
      void api
        .getKeepAwake()
        .then((status) => {
          if (live) setAwake(status);
        })
        .catch((cause) => {
          if (live) setError(normalizeError(cause));
        })
        .finally(() => {
          if (live) setAwakeLoading(false);
        });
    };
    readAwake();
    window.addEventListener("focus", readAwake);
    return () => {
      live = false;
      window.removeEventListener("focus", readAwake);
    };
  }, [api]);
  useEffect(() => {
    let live = true;
    setRelayLoading(true);
    setRelayReadFailed(false);
    void api
      .getNetworkSettings()
      .then((ns) => {
        if (!live) return;
        setRelay(ns);
        setRelayUrl(ns.relay_url);
        setRelayEnabled(ns.enabled);
        setRelayKey("");
      })
      .catch((cause) => {
        if (!live) return;
        setRelayReadFailed(true);
        setError(normalizeError(cause));
      })
      .finally(() => {
        if (live) setRelayLoading(false);
      });
    return () => {
      live = false;
    };
  }, [api, relayReload]);
  async function reloadAwake() {
    setAwakeLoading(true);
    setError(null);
    try {
      setAwake(await api.getKeepAwake());
    } catch (cause) {
      setError(normalizeError(cause));
    } finally {
      setAwakeLoading(false);
    }
  }
  async function saveRelay() {
    if (!relay || relayLoading || relayReadFailed || relaySaving) return;
    setRelaySaving(true);
    setRelaySaved(false);
    setError(null);
    try {
      const result = await api.updateNetworkSettings({
        enabled: relayEnabled,
        relay_url: relayUrl.trim(),
        access_key: relayKey || null, // null = keep existing
      });
      setRelay(result);
      setRelayUrl(result.relay_url);
      setRelayEnabled(result.enabled);
      setRelayKey("");
      setRelaySaved(true);
      onSaved();
    } catch (cause) {
      setError(normalizeError(cause));
    } finally {
      setRelaySaving(false);
    }
  }
  async function save() {
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      await api.updateSettings({ device_name: settings.device_name.trim() });
      setSaved(true);
      onSaved();
    } catch (cause) {
      setError(normalizeError(cause));
    } finally {
      setBusy(false);
    }
  }
  async function toggleAutostart() {
    if (autostart === null) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.setAutostart(!autostart);
      setAutostart(result.enabled);
    } catch (cause) {
      setError(normalizeError(cause));
      try {
        setAutostart((await api.getAutostart()).enabled);
      } catch {
        setAutostart(null);
      }
    } finally {
      setBusy(false);
    }
  }
  async function toggleAwake() {
    if (!awake) return;
    setBusy(true);
    setError(null);
    try {
      setAwake(await api.setKeepAwake(!awake.enabled));
    } catch (cause) {
      setError(normalizeError(cause));
      try {
        setAwake(await api.getKeepAwake());
      } catch {
        setAwake(null);
      }
    } finally {
      setBusy(false);
    }
  }
  const awakeStatus = awakeLoading
    ? "正在读取保持活跃状态…"
    : !awake
      ? "未能读取保持活跃状态"
      : !awake.supported
        ? "当前系统暂不支持保持活跃"
        : awake.active
          ? "已生效 · ArcLink 运行期间保持电脑活跃"
          : awake.enabled
            ? "已开启偏好，但当前未生效"
            : "关闭时遵循系统休眠设置";
  return (
    <div className="settings-content">
      {error && <ErrorBanner error={error} />}
      <section className="settings-section">
        <h2 className="settings-heading">通用</h2>
        <div className="settings-group">
          <div className="settings-item field">
            <label htmlFor="device-name">主机名称</label>
            <div className="input-row">
              <input
                id="device-name"
                value={settings.device_name}
                maxLength={64}
                onChange={(event) => {
                  setSettings({ device_name: event.target.value });
                  setSaved(false);
                }}
              />
              <button
                className="button secondary compact"
                onClick={() => void save()}
                disabled={
                  busy ||
                  !settings.device_name.trim() ||
                  settings.device_name === snapshot.settings.device_name
                }
              >
                {saved ? "已保存" : busy ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
          <div className="settings-item setting-row">
            <div>
              <strong>登录时启动</strong>
              <p>
                {autostart === null
                  ? "尚未读取系统登录启动状态"
                  : "登录后在菜单栏保持可用"}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autostart ?? false}
              aria-label="登录时启动"
              className={`switch ${autostart ? "enabled" : ""}`}
              disabled={busy || autostart === null}
              onClick={() => void toggleAutostart()}
            >
              <span />
            </button>
          </div>
          <div className="settings-item">
            <div className="setting-row">
              <div>
                <strong>保持电脑活跃</strong>
                <p>防止自动休眠，允许熄屏和锁屏</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="保持电脑活跃"
                aria-checked={awake?.enabled ?? false}
                className={`switch ${awake?.enabled ? "enabled" : ""}`}
                disabled={busy || awakeLoading || !awake?.supported}
                onClick={() => void toggleAwake()}
              >
                <span />
              </button>
            </div>
            <p
              className={`setting-status ${awake?.active ? "active" : ""}`}
              role="status"
            >
              {awakeStatus}
            </p>
            {!awake && !awakeLoading && (
              <button
                className="text-button"
                onClick={() => void reloadAwake()}
              >
                重试读取保持活跃状态
              </button>
            )}
            {awake?.error && <ErrorBanner error={awake.error} />}
          </div>
        </div>
      </section>
      <section className="settings-section">
        <h2 className="settings-heading">连接</h2>
        <div className="settings-group">
          <div className="settings-item setting-row">
            <strong>连接方式</strong>
            <span className="setting-value">自动连接 · 优先直连</span>
          </div>
          <div className="settings-item">
            <strong>连接身份</strong>
            <code className="endpoint">
              {snapshot.status.network.endpoint_id ?? "等待网络服务启动"}
            </code>
          </div>
        </div>
        <h3 className="settings-subheading">中继网络</h3>
        {relayLoading && <p role="status">正在读取中继设置…</p>}
        {relayReadFailed && (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setError(null);
              setRelayReload((value) => value + 1);
            }}
          >
            重新读取中继设置
          </button>
        )}
        <div className="settings-group">
          <div className="settings-item setting-row">
            <div>
              <strong>启用中继</strong>
              <p>
                {relayEnabled
                  ? "通过中继服务器转发，支持跨网络连接"
                  : "仅使用直连和公共中继"}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={relayEnabled}
              aria-label="启用中继"
              className={`switch ${relayEnabled ? "enabled" : ""}`}
              disabled={relaySaving || relayLoading || relayReadFailed}
              onClick={() => {
                setRelayEnabled((v) => !v);
                setRelaySaved(false);
              }}
            >
              <span />
            </button>
          </div>
          {relayEnabled && (
            <>
              <div className="settings-item field">
                <label htmlFor="relay-url">中继地址</label>
                <input
                  id="relay-url"
                  disabled={relaySaving || relayLoading || relayReadFailed}
                  value={relayUrl}
                  placeholder="https://iroh.classktv.com/"
                  onChange={(e) => {
                    setRelayUrl(e.target.value);
                    setRelaySaved(false);
                  }}
                />
              </div>
              <div className="settings-item field">
                <label htmlFor="relay-key">
                  访问密钥
                  {relay?.has_access_key && (
                    <span className="subtle"> · 已配置（留空保持不变）</span>
                  )}
                </label>
                <input
                  id="relay-key"
                  disabled={relaySaving || relayLoading || relayReadFailed}
                  type="password"
                  value={relayKey}
                  placeholder={
                    relay?.has_access_key
                      ? "留空保持现有密钥"
                      : "输入中继服务器的访问密钥"
                  }
                  autoComplete="off"
                  onChange={(e) => {
                    setRelayKey(e.target.value);
                    setRelaySaved(false);
                  }}
                />
              </div>
            </>
          )}
          <div className="settings-item">
            <button
              className="button secondary compact"
              disabled={
                !relay ||
                relayLoading ||
                relayReadFailed ||
                relaySaving ||
                relaySaved
              }
              onClick={() => void saveRelay()}
            >
              {relaySaved ? "已保存" : relaySaving ? "保存中…" : "保存中继设置"}
            </button>
          </div>
        </div>
        <p className="settings-note">
          配置私有中继后，配对邀请会自动包含中继地址和密钥，远程设备可跨网络连接。更换地址时需重新填写密钥；已有远程设备需重新导入邀请以更新连接信息。
        </p>
      </section>
      <section className="settings-section">
        <h2 className="settings-heading">诊断</h2>
        <div className="settings-group">
          <button className="settings-link" onClick={onLogs}>
            <span>
              <strong>运行日志</strong>
              <small>查看最近记录、复制或导出</small>
            </span>
            <span aria-hidden="true" className="chevron">
              ›
            </span>
          </button>
        </div>
      </section>
      <section className="settings-section">
        <h2 className="settings-heading">应用</h2>
        <div className="settings-group">{application}</div>
      </section>
      <button className="button danger-outline full" onClick={onExit}>
        退出应用
      </button>
    </div>
  );
}
