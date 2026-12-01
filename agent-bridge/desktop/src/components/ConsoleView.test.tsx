import { expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
