import { controllerBridge } from "../controllerBridge";
import type { ManagedProject } from "../types";
import { expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConsoleView } from "./ConsoleView";
import { previewControllerBridge } from "../preview";
import type { ControllerDevice } from "../controllerTypes";

test("empty state opens pairing, auto-formats pair code, and pairs a device", async () => {
  const paired: ControllerDevice = {
    device_id: "mac-new",
    endpoint_id: "ep-new",
    name: "Studio Mac",
    relay_url: null,
    paired_at: new Date().toISOString(),
    last_seen: new Date().toISOString(),
    state: "connected",
    path_kind: "direct",
  };
  let devices: ControllerDevice[] = [];
  const api = previewControllerBridge("console-empty");
  api.listDevices = vi.fn(async () => devices);
  api.pairByCode = vi.fn(async (code: string) => {
    expect(code).toBe("ABC-123");
    devices = [paired];
    return paired;
  });

  const { container } = render(<ConsoleView api={api} />);
  expect(await screen.findByText("尚未配对远程设备")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "配对远程设备" }));
  expect(container.querySelector(".console-layout")).toHaveAttribute(
    "data-pairing",
    "true",
  );

  const input = screen.getByLabelText("输入 6 位配对码");
  const submit = screen.getByRole("button", { name: "配对" });
  expect(submit).toBeDisabled();

  await userEvent.type(input, "abc123");
  expect(input).toHaveValue("ABC-123");
  expect(submit).toBeEnabled();

  await userEvent.click(submit);
  expect(api.pairByCode).toHaveBeenCalledWith("ABC-123");
  expect(
    await screen.findByRole("button", { name: /^Studio Mac/ }),
  ).toBeVisible();
  expect(container.querySelector(".console-layout")).toHaveAttribute(
    "data-pairing",
    "false",
  );
});

test("switching pair mode clears input/error and Escape closes pairing sheet", async () => {
  const api = previewControllerBridge("console-empty");
  api.pairByCode = vi
    .fn()
    .mockRejectedValue({ code: "code_expired", message: "配对码已过期，请重新获取。" });

  const { container } = render(<ConsoleView api={api} />);
  await userEvent.click(
    await screen.findByRole("button", { name: "配对远程设备" }),
  );

  await userEvent.type(screen.getByLabelText("输入 6 位配对码"), "XYZ789");
  await userEvent.click(screen.getByRole("button", { name: "配对" }));
  expect(await screen.findByText("配对码已过期，请重新获取。")).toBeVisible();

  await userEvent.click(screen.getByRole("tab", { name: "JSON" }));
  expect(screen.getByLabelText("粘贴邀请 JSON")).toHaveValue("");
  expect(
    screen.queryByText("配对码已过期，请重新获取。"),
  ).not.toBeInTheDocument();

  fireEvent.keyDown(window, { key: "Escape" });
  expect(container.querySelector(".console-layout")).toHaveAttribute(
    "data-pairing",
    "false",
  );
});

test("drill-down navigation steps through devices, projects, threads, opens tab, and navigates back", async () => {
  const api = previewControllerBridge("console");
  const { container } = render(<ConsoleView api={api} />);

  const layout = container.querySelector(".console-layout")!;
  expect(layout).toHaveAttribute("data-stage", "devices");

  await userEvent.click(
    await screen.findByRole("button", { name: /^Mac Studio（办公室）/ }),
  );
  expect(layout).toHaveAttribute("data-stage", "projects");

  await userEvent.click(
    await screen.findByRole("button", { name: /arclink-desktop/ }),
  );
  expect(layout).toHaveAttribute("data-stage", "threads");

  await userEvent.click(
    await screen.findByRole("button", { name: /检查桌面端控制台布局/ }),
  );
  expect(layout).toHaveAttribute("data-stage", "chat");
  // A tab should be opened
  expect(container.querySelector(".console-tab.active")).toBeTruthy();
  expect(
    await screen.findByText("帮我检查 320×480 弹窗的滚动条问题。"),
  ).toBeVisible();

  // Navigate back through project/device levels
  await userEvent.click(screen.getByRole("button", { name: "返回项目列表" }));
  expect(layout).toHaveAttribute("data-stage", "projects");

  await userEvent.click(screen.getByRole("button", { name: "返回远程设备" }));
  expect(layout).toHaveAttribute("data-stage", "devices");
});

test("removing a remote device requires confirmation and refreshes list", async () => {
  const api = previewControllerBridge("console");
  let removed = false;
  const initialDevices = await api.listDevices();
  api.listDevices = vi.fn(async () =>
    removed ? initialDevices.slice(1) : initialDevices,
  );
  api.removeDevice = vi.fn(async () => {
    removed = true;
  });

  render(<ConsoleView api={api} />);
  await userEvent.click(
    await screen.findByRole("button", { name: "移除 Mac Studio（办公室）" }),
  );
  expect(screen.getByRole("dialog")).toHaveTextContent("移除远程设备");

  await userEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(api.removeDevice).not.toHaveBeenCalled();

  await userEvent.click(
    screen.getByRole("button", { name: "移除 Mac Studio（办公室）" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "移除" }));
  expect(api.removeDevice).toHaveBeenCalledWith("preview-mac-1");
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: /^Mac Studio（办公室）/ }),
    ).not.toBeInTheDocument(),
  );
  expect(
    screen.getByRole("button", { name: /^MacBook Pro 16/ }),
  ).toBeVisible();
});


test("tab title/status updates do not restart the active chat sync", async () => {
  const api = previewControllerBridge("console");
  const snapshot = await api.threadSnapshot("preview-mac-1", "preview-thread-1");
  api.threadSnapshot = vi.fn().mockResolvedValueOnce(snapshot)
    .mockImplementation(() => new Promise<never>(() => {}));
  api.threadWait = vi.fn(() => new Promise<never>(() => {}));
  render(<ConsoleView api={api} />);
  await userEvent.click(await screen.findByRole("button", { name: /检查桌面端控制台布局/ }));
  expect(await screen.findByText("帮我检查 320×480 弹窗的滚动条问题。")).toBeVisible();
  expect(api.threadSnapshot).toHaveBeenCalledTimes(1);
  expect(api.threadWait).toHaveBeenCalledTimes(1);
});


test("two Macs with matching thread IDs keep independent tabs, requests and drafts", async () => {
  const api = previewControllerBridge("console");
  const devices = (await api.listDevices()).map(d => ({ ...d, state: "connected" as const }));
  const base = await api.threadSnapshot("preview-mac-1", "preview-thread-1");
  const title = (id: string) => id === "preview-mac-1" ? "Task A" : "Task B";
  api.listDevices = vi.fn(async () => devices);
  api.listThreads = vi.fn(async id => [{ ...base.thread, title: title(id) }]);
  api.threadSnapshot = vi.fn(async id => ({ ...base, thread: { ...base.thread, title: title(id) }, messages: [] }));
  api.threadWait = vi.fn(() => new Promise<never>(() => {}));
  render(<ConsoleView api={api} />);
  await userEvent.click(await screen.findByRole("button", { name: /Task A/ }));
  const firstInput = await screen.findByRole("textbox");
  await userEvent.type(firstInput, "draft for A");
  await userEvent.click(screen.getByRole("button", { name: /^MacBook Pro 16/ }));
  await userEvent.click(await screen.findByRole("button", { name: /Task B/ }));
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  expect(screen.getByRole("textbox")).toHaveValue("");
  await userEvent.type(screen.getByRole("textbox"), "draft for B");
  await userEvent.click(screen.getByRole("tab", { name: "Task A" }));
  expect(screen.getByRole("textbox")).toHaveValue("draft for A");
  expect(api.threadSnapshot).toHaveBeenCalledTimes(2);
  expect(api.threadSnapshot).toHaveBeenNthCalledWith(1, "preview-mac-1", base.thread.id);
  expect(api.threadSnapshot).toHaveBeenNthCalledWith(2, "preview-mac-2", base.thread.id);
});

test("catalog errors identify the operation, retry capabilities, and clear after recovery", async () => {
  const api = previewControllerBridge("console");
  const projects = await api.listProjects("preview-mac-1");
  api.listProjects = vi.fn().mockRejectedValueOnce({ code: "protocol_error", message: "stream closed" }).mockResolvedValue(projects);
  api.describeEnvironment = vi.fn().mockRejectedValueOnce({ code: "disconnected", message: "offline" }).mockResolvedValue({ environment_id: "env", capabilities: ["managed_claude_v1"] });
  vi.useFakeTimers();
  try {
    await act(async () => { render(<ConsoleView api={api} />); });
    expect(screen.getByRole("alert")).toHaveTextContent("同步项目失败（protocol_error）：stream closed");
    expect(screen.getByRole("alert")).toHaveTextContent("同步 Agent 能力失败（disconnected）：offline");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.describeEnvironment).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /arclink-desktop/ })).toBeVisible();
  } finally { vi.useRealTimers(); }
});

test("catalog reads wait for connection and refresh immediately on reconnect without clearing successful data", async () => {
  const api = previewControllerBridge("console");
  const devices = (await api.listDevices()).slice(0, 1).map(device => ({ ...device, state: "connecting" as const }));
  let onState!: Parameters<typeof api.subscribe>[0];
  api.listDevices = vi.fn(async () => devices);
  api.subscribe = vi.fn(async callback => { onState = callback; return () => {}; });
  api.listProjects = vi.fn(api.listProjects);
  api.describeEnvironment = vi.fn(api.describeEnvironment);
  render(<ConsoleView api={api} />);
  await screen.findByRole("button", { name: /^Mac Studio（办公室）/ });
  expect(api.listProjects).not.toHaveBeenCalled();
  expect(api.describeEnvironment).not.toHaveBeenCalled();
  await act(async () => onState({ device_id: devices[0].device_id, state: "connected" }));
  expect(await screen.findByRole("button", { name: /arclink-desktop/ })).toBeVisible();
  expect(api.describeEnvironment).toHaveBeenCalledTimes(1);
  await act(async () => onState({ device_id: devices[0].device_id, state: "disconnected" }));
  expect(screen.getByRole("button", { name: /arclink-desktop/ })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("等待连接恢复");
  await act(async () => onState({ device_id: devices[0].device_id, state: "connected" }));
  await waitFor(() => expect(api.describeEnvironment).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a delayed device list cannot overwrite a newer disconnect event", async () => {
  const api = previewControllerBridge("console");
  const devices = await api.listDevices();
  let finish!: (value: ControllerDevice[]) => void;
  let onState!: Parameters<typeof api.subscribe>[0];
  api.listDevices = vi.fn(() => new Promise<ControllerDevice[]>(resolve => { finish = resolve; }));
  api.subscribe = vi.fn(async callback => { onState = callback; return () => {}; });
  await act(async () => { render(<ConsoleView api={api} />); });
  await act(async () => onState({ device_id: devices[0].device_id, state: "disconnected" }));
  await act(async () => finish(devices));
  expect(screen.getByRole("button", { name: /^Mac Studio（办公室）/ })).toHaveTextContent("离线");
});

test("device listener is cleaned up even when registration finishes after unmount", async () => {
  const api = previewControllerBridge("console-empty");
  const cleanup = vi.fn();
  let finish!: (cleanup: () => void) => void;
  api.subscribe = vi.fn(() => new Promise<() => void>(resolve => { finish = resolve; }));
  api.listDevices = vi.fn(async () => []);
  const { unmount } = render(<ConsoleView api={api} />);
  unmount();
  await act(async () => finish(cleanup));
  expect(cleanup).toHaveBeenCalledOnce();
  expect(api.listDevices).not.toHaveBeenCalled();
});

test("device relay dialog supports syncing local relay and manual relay updates", async () => {
  const api = previewControllerBridge("console");
  const devices = await api.listDevices();
  const target = devices[0];
  api.updateDeviceRelay = vi.fn(async (_deviceId, update) => ({
    ...target,
    relay_url: update.use_local_relay ? "https://47.121.193.181/" : update.relay_url,
    state: "connecting" as const,
  }));

  render(<ConsoleView api={api} />);
  await screen.findByRole("button", { name: /^Mac Studio（办公室）/ });

  // Open relay dialog and sync local private relay in one click
  await userEvent.click(screen.getByRole("button", { name: `中继设置 ${target.name}` }));
  expect(screen.getByRole("dialog", { name: `中继设置 · ${target.name}` })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "同步本机私有中继配置并重连" }));

  expect(api.updateDeviceRelay).toHaveBeenCalledWith(target.device_id, {
    relay_url: null,
    relay_access_key: null,
    use_local_relay: true,
  });
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: `中继设置 · ${target.name}` })).not.toBeInTheDocument(),
  );

  // Re-open and submit manual relay URL + key
  await userEvent.click(screen.getByRole("button", { name: `中继设置 ${target.name}` }));
  const urlInput = screen.getByLabelText("中继地址（HTTPS）");
  await userEvent.clear(urlInput);
  await userEvent.type(urlInput, "https://relay.example.com");
  await userEvent.type(screen.getByLabelText("访问密钥"), "secret-key-1");
  await userEvent.click(screen.getByRole("button", { name: "保存并重连" }));

  expect(api.updateDeviceRelay).toHaveBeenLastCalledWith(target.device_id, {
    relay_url: "https://relay.example.com",
    relay_access_key: "secret-key-1",
    use_local_relay: false,
  });
});

test("failed device state event surfaces failure detail in catalog alert", async () => {
  const api = previewControllerBridge("console");
  const devices = (await api.listDevices()).slice(0, 1).map((d) => ({ ...d, state: "connecting" as const }));
  let onState!: Parameters<typeof api.subscribe>[0];
  api.listDevices = vi.fn(async () => devices);
  api.subscribe = vi.fn(async (cb) => {
    onState = cb;
    return () => {};
  });

  render(<ConsoleView api={api} />);
  await screen.findByRole("button", { name: /^Mac Studio（办公室）/ });
  await act(async () =>
    onState({
      device_id: devices[0].device_id,
      state: "failed",
      detail: "Connecting to the Mac timed out.",
    }),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "远程设备连接失败（Connecting to the Mac timed out.），正在等待连接恢复。",
  );
});

function releaseDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function releaseFixture() {
  return {
    ...controllerBridge,
    listDevices: vi.fn().mockResolvedValue([
      { device_id: "one", name: "Mac One", state: "connected" },
      { device_id: "two", name: "Mac Two", state: "connected" },
    ]),
    subscribe: vi.fn().mockResolvedValue(() => {}),
    listProjects: vi
      .fn()
      .mockImplementation(async (id: string) => [
        { id: id + "-project", name: id + " project" },
      ]),
    describeEnvironment: vi.fn().mockResolvedValue({ capabilities: [] }),
    listThreads: vi.fn().mockResolvedValue([]),
  };
}

test("unmount cleans a subscription that resolves late", async () => {
  const api = releaseFixture();
  const pending = releaseDeferred<() => void>();
  api.subscribe.mockReturnValue(pending.promise);
  const view = render(<ConsoleView api={api} />);
  const dispose = vi.fn();
  view.unmount();
  await act(async () => pending.resolve(dispose));
  expect(dispose).toHaveBeenCalledTimes(1);
});

test("late project creation on old Mac cannot change new Mac project list", async () => {
  const api = releaseFixture();
  const creation = releaseDeferred<ManagedProject>();
  const createProject = vi.fn().mockReturnValue(creation.promise);
  const view = render(<ConsoleView api={{ ...api, createProject }} />);
  await screen.findByRole("button", { name: "one project" });
  fireEvent.click(screen.getAllByRole("button", { name: "+ 添加" })[0]);
  fireEvent.change(screen.getByLabelText("项目名称"), {
    target: { value: "Old creation" },
  });
  fireEvent.change(screen.getByLabelText("远程目录"), {
    target: { value: "/tmp/old" },
  });
  fireEvent.click(screen.getByRole("button", { name: "创建" }));
  await waitFor(() => expect(createProject).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: /^Mac Two/ }));
  await screen.findByRole("button", { name: "two project" });
  await act(async () =>
    creation.resolve({
      id: "old-created",
      name: "Old creation",
      canonical_root: "/tmp",
      created_at: "now",
      updated_at: "now",
    }),
  );
  expect(
    screen.getByRole("button", { name: "two project" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "one project" }),
  ).not.toBeInTheDocument();
  expect(view.container.querySelector("button button")).toBeNull();
});

test("tabs retain device ownership, drafts and one sync loop while browsing other Macs", async () => {
  const api = previewControllerBridge("console");
  const devices = (await api.listDevices()).map(device => ({ ...device, state: "connected" as const }));
  api.listDevices = vi.fn(async () => devices);
  const sample = await api.threadSnapshot("", "");
  // Deliberately collide IDs across devices; ownership must not depend on UUID luck.
  api.listThreads = vi.fn(async (id) => [
    { ...sample.thread, id: "same-thread", title: id + " chat" },
  ]);
  api.threadSnapshot = vi.fn(async (id) => ({
    ...sample,
    thread: { ...sample.thread, id: "same-thread", title: id + " chat" },
    messages: [],
    runs: [],
    approvals: [],
  }));
  api.threadWait = vi.fn(() => new Promise<never>(() => {}));
  api.threadSend = vi.fn().mockResolvedValue(null);
  const view = render(<ConsoleView api={api} />);
  fireEvent.click(
    await screen.findByRole("button", { name: /^preview-mac-1 chat/ }),
  );
  const first = await screen.findByRole("textbox");
  fireEvent.change(first, { target: { value: "first draft" } });
  fireEvent.click(screen.getByRole("button", { name: /^MacBook Pro 16/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /^preview-mac-2 chat/ }),
  );
  const second = await screen.findByRole("textbox");
  fireEvent.change(second, { target: { value: "second draft" } });
  expect(api.threadSnapshot).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("tab", { name: "preview-mac-1 chat" }));
  expect(screen.getByRole("textbox")).toHaveValue("first draft");
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  await waitFor(() =>
    expect(api.threadSend).toHaveBeenCalledWith(
      "preview-mac-1",
      expect.any(String),
      "same-thread",
      expect.any(String),
      "first draft",
      "1",
    ),
  );
  fireEvent.click(screen.getByRole("tab", { name: "preview-mac-2 chat" }));
  expect(screen.getByRole("textbox")).toHaveValue("second draft");
  expect(api.threadSnapshot).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector("button button")).toBeNull();
});

test("stop and approval stay on the tab owner after selecting a different device", async () => {
  const api = previewControllerBridge("console");
  const sample = await api.threadSnapshot("", "");
  sample.runs = [
    {
      id: "run",
      thread_id: sample.thread.id,
      status: "waiting_approval",
      revision: "1",
    },
  ];
  sample.approvals = [
    {
      id: "approval",
      run_id: "run",
      state: "pending",
      kind: "command",
      target: "fixture",
      detail: "fixture",
    },
  ];
  api.threadSnapshot = vi.fn().mockResolvedValue(sample);
  api.threadWait = vi.fn(() => new Promise<never>(() => {}));
  api.threadInterrupt = vi.fn().mockResolvedValue(null);
  api.threadApproval = vi.fn().mockResolvedValue(null);
  render(<ConsoleView api={api} />);
  fireEvent.click(
    await screen.findByRole("button", { name: /检查桌面端控制台布局/ }),
  );
  await screen.findAllByRole("button", { name: "停止" });
  fireEvent.click(screen.getByRole("button", { name: /^MacBook Pro 16/ }));
  fireEvent.click(screen.getAllByRole("button", { name: "停止" })[0]);
  await waitFor(() =>
    expect(api.threadInterrupt).toHaveBeenCalledWith(
      "preview-mac-1",
      expect.any(String),
      sample.thread.id,
    ),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "批准" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "批准" }));
  await waitFor(() =>
    expect(api.threadApproval).toHaveBeenCalledWith(
      "preview-mac-1",
      expect.any(String),
      sample.thread.id,
      "approval",
      true,
    ),
  );
});

test("per-device tab limit preserves existing tabs and frees capacity after closing", async () => {
  const api = previewControllerBridge("console");
  const sample = await api.threadSnapshot("", "");
  const threads = Array.from({ length: 5 }, (_, i) => ({
    ...sample.thread,
    id: `thread-${i}`,
    title: `Conversation ${i}`,
  }));
  api.listThreads = vi.fn(async () => threads);
  api.threadSnapshot = vi.fn(async (_device, tid) => ({
    ...sample,
    thread: threads.find((t) => t.id === tid)!,
    messages: [],
  }));
  api.threadWait = vi.fn(() => new Promise<never>(() => {}));
  render(<ConsoleView api={api} />);
  for (let i = 0; i < 4; i++) {
    fireEvent.click(
      await screen.findByRole("button", {
        name: new RegExp(`^Conversation ${i}`),
      }),
    );
    await screen.findByRole("tab", { name: `Conversation ${i}` });
  }
  fireEvent.click(screen.getByRole("button", { name: /^Conversation 4/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent("最多打开 4 个");
  expect(screen.getAllByRole("tab")).toHaveLength(4);
  expect(api.threadSnapshot).toHaveBeenCalledTimes(4);
  fireEvent.click(screen.getByRole("button", { name: /^Conversation 0/ }));
  expect(screen.getByRole("tab", { name: "Conversation 0" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "关闭 Conversation 0" }));
  fireEvent.click(screen.getByRole("button", { name: /^Conversation 4/ }));
  expect(
    await screen.findByRole("tab", { name: "Conversation 4" }),
  ).toHaveAttribute("aria-selected", "true");
  expect(screen.getAllByRole("tab")).toHaveLength(4);
});

test("event subscription errors are visible without preventing device reads", async () => {
  const api = releaseFixture();
  api.subscribe.mockRejectedValue({
    code: "native_error",
    message: "设备事件暂不可用",
  });
  render(<ConsoleView api={api} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "设备事件暂不可用",
  );
  expect(await screen.findByRole("button", { name: /^Mac One/ })).toBeVisible();
});
