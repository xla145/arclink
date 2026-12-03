import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { localWorkbenchApi } from "../workbenchApi";
import { WorkspaceTerminalDrawer } from "./WorkspaceTerminalDrawer";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 14;
    options = {};
    open() {}
    focus() {}
    loadAddon() {}
    onData() {
      return { dispose() {} };
    }
    onSelectionChange() {
      return { dispose() {} };
    }
    clear() {}
    dispose() {}
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    proposeDimensions() {
      return undefined;
    }
  },
}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => vi.unstubAllGlobals());

function createApi() {
  let next = 0;
  return {
    ...localWorkbenchApi,
    openTerminal: vi.fn(async () => ({ id: String(++next), cwd: "/test" })),
    readTerminal: vi.fn(() => new Promise<never>(() => {})),
    closeTerminal: vi.fn(async () => {}),
  };
}

test("script shortcuts use an independent PTY in the selected project", async () => {
  const api = createApi();
  const onRunRequestConsumed = vi.fn();
  const props = {
    cwd: "/test",
    projectId: "project-1",
    isLocal: true,
    workbenchApi: api,
    onRunRequestConsumed,
    onClose: vi.fn(),
  };
  const user = userEvent.setup();
  const { rerender, unmount } = render(<WorkspaceTerminalDrawer {...props} />);
  await waitFor(() =>
    expect(api.openTerminal).toHaveBeenCalledWith(
      "project-1",
      80,
      14,
      undefined,
    ),
  );

  const script = {
    seq: 1,
    projectId: "project-1",
    command: "printf 'hello'",
    label: "测试脚本",
  };
  rerender(<WorkspaceTerminalDrawer {...props} runRequest={script} />);
  await waitFor(() =>
    expect(api.openTerminal).toHaveBeenCalledWith(
      "project-1",
      80,
      14,
      script.command,
    ),
  );
  expect(onRunRequestConsumed).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("tab", { name: "测试脚本", selected: true }),
  ).toBeVisible();

  await user.click(screen.getByRole("tab", { name: "终端 1" }));
  expect(api.closeTerminal).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "关闭 测试脚本" }));
  await waitFor(() => expect(api.closeTerminal).toHaveBeenCalledWith("2"));
  expect(api.closeTerminal).not.toHaveBeenCalledWith("1");

  unmount();
  await waitFor(() => expect(api.closeTerminal).toHaveBeenCalledWith("1"));
});

test("a PTY that finishes opening after its project changes is closed", async () => {
  const api = createApi();
  let resolve!: (value: { id: string; cwd: string }) => void;
  api.openTerminal.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const props = {
    cwd: "/test",
    isLocal: true,
    workbenchApi: api,
    onClose: vi.fn(),
  };
  const { rerender } = render(
    <WorkspaceTerminalDrawer {...props} projectId="first" />,
  );
  await waitFor(() => expect(api.openTerminal).toHaveBeenCalledTimes(1));

  rerender(<WorkspaceTerminalDrawer {...props} projectId="second" />);
  await waitFor(() => expect(api.openTerminal).toHaveBeenCalledTimes(2));
  await act(async () => resolve({ id: "stale", cwd: "/test" }));

  expect(api.closeTerminal).toHaveBeenCalledWith("stale");
  expect(api.readTerminal).not.toHaveBeenCalledWith("stale", "0");
});
