import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { controllerBridge } from "../controllerBridge";
import type { ManagedProject } from "../types";
import { ConsoleView } from "./ConsoleView";
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture() {
  return {
    ...controllerBridge,
    listDevices: vi.fn().mockResolvedValue([
      { device_id: "one", name: "Mac One", state: "connected" },
      { device_id: "two", name: "Mac Two", state: "connected" },
    ]),
    subscribe: vi.fn().mockResolvedValue(() => {}),
    listProjects: vi.fn().mockImplementation(async (id: string) => [{ id: id + "-project", name: id + " project" }]),
    describeEnvironment: vi.fn().mockResolvedValue({ capabilities: [] }),
    listThreads: vi.fn().mockResolvedValue([]),
  };
}

test("unmount cleans a subscription that resolves late", async () => {
  const api = fixture();
  const pending = deferred<() => void>();
  api.subscribe.mockReturnValue(pending.promise);
  const view = render(<ConsoleView api={api} />);
  const dispose = vi.fn();
  view.unmount();
  await act(async () => pending.resolve(dispose));
  expect(dispose).toHaveBeenCalledTimes(1);
});

test("late project creation on old Mac cannot change new Mac project list", async () => {
  const api = fixture();
  const creation = deferred<ManagedProject>();
  const createProject = vi.fn().mockReturnValue(creation.promise);
  const view = render(<ConsoleView api={{ ...api, createProject }} />);
  await screen.findByRole("button", { name: "one project" });
  fireEvent.click(screen.getByRole("button", { name: "添加" }));
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "Old creation" } });
  fireEvent.change(screen.getByLabelText("路径"), { target: { value: "/tmp/old" } });
  fireEvent.click(screen.getByRole("button", { name: "创建" }));
  await waitFor(() => expect(createProject).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: /^Mac Two/ }));
  await screen.findByRole("button", { name: "two project" });
  await act(async () => creation.resolve({ id: "old-created", name: "Old creation", canonical_root: "/tmp", created_at: "now", updated_at: "now" }));
  expect(screen.getByRole("button", { name: "two project" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "one project" })).not.toBeInTheDocument();
  expect(view.container.querySelector("button button")).toBeNull();
});
