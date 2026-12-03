import { useCallback, useEffect, useRef, useState } from "react";
import type { ControllerBridge } from "../controllerBridge";
import type { RemoteDirectoryListing } from "../controllerTypes";
import { Icon } from "./Icons";

function parseError(error: unknown): { code: string; message: string } {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return {
      code:
        "code" in error && typeof error.code === "string"
          ? error.code
          : "unknown",
      message: error.message,
    };
  }
  return {
    code: "unknown",
    message: typeof error === "string" ? error : "操作失败，请重试。",
  };
}

function browseErrorMessage(
  error: unknown,
  deviceName: string,
  isLocal = false,
): { code: string; message: string } {
  const parsed = parseError(error);
  if (parsed.code === "unsupported") {
    return {
      code: parsed.code,
      message: `${deviceName} 上的 ArcLink 版本较旧，暂不支持浏览目录，可返回手动输入路径。`,
    };
  }
  if (parsed.code === "forbidden") {
    return {
      code: parsed.code,
      message: isLocal
        ? "仅支持浏览本机个人目录（~）内的文件夹。"
        : "仅支持浏览远程 Mac 个人目录（~）内的文件夹。",
    };
  }
  if (parsed.code === "not_found") {
    return {
      code: parsed.code,
      message: "该目录不存在或没有访问权限。",
    };
  }
  return parsed;
}

function createFolderErrorMessage(error: unknown): string {
  const parsed = parseError(error);
  if (parsed.code === "unsupported") {
    return "远程 Mac 版本较旧，请更新后再新建文件夹。";
  }
  if (parsed.code === "directory_unavailable") {
    return "无法创建文件夹：名称可能已存在，或没有写入权限。";
  }
  if (parsed.code === "forbidden") {
    return "文件夹名称或位置不允许。";
  }
  return parsed.message;
}

function folderBaseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed) return "/";
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function isValidFolderName(name: string): boolean {
  if (!name || name === "." || name === ".." || name.startsWith(".")) {
    return false;
  }
  if (name.includes("/") || name.includes("\\")) return false;
  return !/[\u0000-\u001f\u007f]/.test(name);
}

export function RemoteFolderPicker({
  api,
  deviceId,
  deviceName,
  isLocal = false,
  initialPath,
  onSelect,
  onCancel,
}: {
  api: ControllerBridge;
  deviceId: string;
  deviceName: string;
  isLocal?: boolean;
  initialPath?: string;
  onSelect: (path: string) => void;
  onCancel: () => void;
}) {
  const [listing, setListing] = useState<RemoteDirectoryListing | null>(null);
  const [homePath, setHomePath] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const requestSeq = useRef(0);

  const load = useCallback(
    async (targetPath: string, fallbackHome = false) => {
      const seq = ++requestSeq.current;
      setLoading(true);
      setError(null);
      setCreateError(null);
      try {
        const result = await api.listDirectory(deviceId, targetPath);
        if (requestSeq.current !== seq) return;
        setListing(result);
        if (result.parent === null) {
          setHomePath(result.path);
        }
      } catch (cause) {
        if (requestSeq.current !== seq) return;
        const failure = browseErrorMessage(cause, deviceName, isLocal);
        if (
          fallbackHome &&
          targetPath !== "~" &&
          (failure.code === "not_found" || failure.code === "forbidden")
        ) {
          void load("~", false);
          return;
        }
        setError(failure.message);
      } finally {
        if (requestSeq.current === seq) {
          setLoading(false);
        }
      }
    },
    [api, deviceId, deviceName, isLocal],
  );

  useEffect(() => {
    const start = initialPath?.trim() || "~";
    void load(start, start !== "~");
    return () => {
      requestSeq.current += 1;
    };
  }, [initialPath, load]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (creatingFolder && !creatingBusy) {
        setCreatingFolder(false);
        setNewFolderName("");
        setCreateError(null);
        return;
      }
      if (!creatingBusy) {
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [creatingBusy, creatingFolder, onCancel]);

  const displayPath = (path: string) => {
    if (homePath && path === homePath) return "~";
    if (homePath && path.startsWith(`${homePath}/`)) {
      return `~${path.slice(homePath.length)}`;
    }
    return path;
  };

  const handleCreateFolder = async () => {
    if (!listing || creatingBusy) return;
    const trimmed = newFolderName.trim();
    if (!isValidFolderName(trimmed)) {
      setCreateError("请输入有效的文件夹名称（不能以 . 开头或包含斜杠）。");
      return;
    }
    setCreatingBusy(true);
    setCreateError(null);
    try {
      const next = await api.createDirectory(deviceId, listing.path, trimmed);
      setListing(next);
      setCreatingFolder(false);
      setNewFolderName("");
    } catch (cause) {
      setCreateError(createFolderErrorMessage(cause));
    } finally {
      setCreatingBusy(false);
    }
  };

  const currentLabel = listing
    ? listing.parent === null
      ? "当前目录（~）"
      : `「${folderBaseName(listing.path)}」`
    : "当前目录";

  return (
    <div className="console-picker">
      <div className="console-subbar">
        <button
          type="button"
          className="icon-button"
          aria-label="返回新建项目"
          onClick={onCancel}
          disabled={creatingBusy}
        >
          <Icon name="arrow" size={14} />
        </button>
        <div className="console-subbar-title">
          <h2>{isLocal ? "选择本地目录" : "选择远程目录"}</h2>
          <small title={listing?.path ?? deviceName}>
            {listing ? displayPath(listing.path) : deviceName}
          </small>
        </div>
        <button
          type="button"
          className="text-button"
          disabled={!listing || loading || creatingBusy}
          onClick={() => {
            setCreatingFolder((v) => !v);
            setNewFolderName("");
            setCreateError(null);
          }}
        >
          {creatingFolder ? "取消" : "+ 新建"}
        </button>
      </div>

      {creatingFolder && listing && (
        <form
          className="console-picker-mkdir"
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreateFolder();
          }}
        >
          <div className="input-row">
            <input
              aria-label="新文件夹名称"
              value={newFolderName}
              onChange={(e) => {
                setNewFolderName(e.target.value);
                if (createError) setCreateError(null);
              }}
              placeholder="输入新文件夹名称"
              maxLength={128}
              autoFocus
              disabled={creatingBusy}
            />
            <button
              type="submit"
              className="button primary compact"
              disabled={creatingBusy || !newFolderName.trim()}
            >
              {creatingBusy ? "创建中" : "创建"}
            </button>
          </div>
          {createError && (
            <div className="console-inline-error" role="alert">
              <Icon name="alert" size={13} />
              <span>{createError}</span>
            </div>
          )}
        </form>
      )}

      <div className="console-picker-body">
        {!listing && loading ? (
          <div className="loading-state console-picker-loading">
            <span className="spinner" />
            <p>正在读取 {deviceName} 上的目录…</p>
          </div>
        ) : !listing && error ? (
          <div className="console-picker-failed">
            <div className="console-inline-error" role="alert">
              <Icon name="alert" size={14} />
              <span>{error}</span>
            </div>
            <div className="console-pair-actions">
              <button
                type="button"
                className="button secondary"
                onClick={onCancel}
              >
                手动输入
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => void load("~", false)}
              >
                重试
              </button>
            </div>
          </div>
        ) : (
          listing && (
            <>
              {error && (
                <div
                  className="console-inline-error console-picker-alert"
                  role="alert"
                >
                  <Icon name="alert" size={14} />
                  <span>{error}</span>
                </div>
              )}

              <div className="console-list-group">
                {listing.parent && (
                  <button
                    type="button"
                    className="console-nav-row console-picker-parent"
                    disabled={loading}
                    onClick={() => void load(listing.parent!, false)}
                  >
                    <span className="console-row-badge">
                      <Icon name="arrow" size={13} />
                    </span>
                    <div className="console-device-info">
                      <span className="name">返回上一级</span>
                      <small title={listing.parent}>
                        {displayPath(listing.parent)}
                      </small>
                    </div>
                  </button>
                )}

                {listing.entries.map((entry) => (
                  <button
                    type="button"
                    key={entry.path}
                    className="console-nav-row"
                    disabled={loading}
                    onClick={() => void load(entry.path, false)}
                  >
                    <span
                      className={`console-row-badge${entry.is_project ? " project" : ""}`}
                    >
                      <Icon name="folder" size={14} />
                    </span>
                    <div className="console-device-info">
                      <span className="name" title={entry.name}>
                        {entry.name}
                      </span>
                    </div>
                    {entry.is_project && (
                      <span className="badge accent console-picker-tag">
                        项目
                      </span>
                    )}
                    <span className="console-chevron" aria-hidden="true">
                      <Icon name="chevron" size={13} />
                    </span>
                  </button>
                ))}
              </div>

              {listing.entries.length === 0 && (
                <p className="subtle centered console-picker-empty">
                  此目录中没有子文件夹，可直接点击下方按钮选择。
                </p>
              )}

              {listing.truncated && (
                <p className="subtle centered console-picker-empty">
                  目录较多，仅显示前 400 个子文件夹。
                </p>
              )}
            </>
          )
        )}
      </div>

      {listing && (
        <div className="console-picker-footer">
          <button
            type="button"
            className="button primary full"
            disabled={loading || creatingBusy}
            onClick={() => onSelect(listing.path)}
          >
            {loading ? "加载中…" : `选择 ${currentLabel}`}
          </button>
        </div>
      )}
    </div>
  );
}
