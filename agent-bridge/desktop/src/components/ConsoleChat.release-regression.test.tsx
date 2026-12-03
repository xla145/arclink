import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ConsoleChat } from "./ConsoleChat";
import { previewControllerBridge } from "../preview";
import type { ThreadSnapshot, ThreadHistory } from "../types";

async function fixture() {
  const api = previewControllerBridge("console");
  const snapshot = await api.threadSnapshot("one", "shared-thread");
  snapshot.thread.id = "shared-thread";
  snapshot.messages = [];
  api.threadSnapshot = vi.fn().mockResolvedValue(snapshot);
  api.threadWait = vi.fn(() => new Promise<never>(() => {}));
  return { api, snapshot };
}

test("callback identity changes do not restart synchronization or erase draft", async () => {
  const { api } = await fixture();
  const view = render(
    <ConsoleChat
      api={api}
      deviceId="one"
      threadId="shared-thread"
      onTitle={() => {}}
    />,
  );
  const input = await screen.findByRole("textbox");
  fireEvent.change(input, { target: { value: "keep this draft" } });
  view.rerender(
    <ConsoleChat
      api={api}
      deviceId="one"
      threadId="shared-thread"
      onTitle={() => {}}
      onStatus={() => {}}
    />,
  );
  await act(async () => {});
  expect(api.threadSnapshot).toHaveBeenCalledTimes(1);
  expect(input).toHaveValue("keep this draft");
});

test("initial snapshot failure is visible and explicit retry can recover", async () => {
  const { api, snapshot } = await fixture();
  api.threadSnapshot = vi
    .fn()
    .mockRejectedValueOnce({ code: "disconnected", message: "设备连接失败" })
    .mockResolvedValue(snapshot);
  render(<ConsoleChat api={api} deviceId="one" threadId="shared-thread" />);
  expect(await screen.findByRole("alert")).toHaveTextContent("设备连接失败");
  fireEvent.click(screen.getByRole("button", { name: "重试同步" }));
  expect(await screen.findByRole("textbox")).toBeEnabled();
  expect(api.threadSnapshot).toHaveBeenCalledTimes(2);
});

test("old device history and operation errors cannot modify the new owner", async () => {
  const { api, snapshot } = await fixture();
  snapshot.has_older_messages = true;
  let resolveHistory!: (value: ThreadHistory) => void;
  api.threadHistory = vi.fn(
    () =>
      new Promise<ThreadHistory>((resolve) => {
        resolveHistory = resolve;
      }),
  );
  const next = {
    ...snapshot,
    has_older_messages: false,
    messages: [
      {
        id: "new",
        thread_id: "shared-thread",
        run_id: null,
        client_message_id: null,
        role: "assistant",
        revision: "1",
        content: { text: "new owner message" },
      },
    ],
  } as ThreadSnapshot;
  api.threadSnapshot = vi
    .fn()
    .mockImplementation(async (id) => (id === "one" ? snapshot : next));
  const view = render(
    <ConsoleChat api={api} deviceId="one" threadId="shared-thread" />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "加载更早消息" }));
  view.rerender(
    <ConsoleChat api={api} deviceId="two" threadId="shared-thread" />,
  );
  await screen.findByText("new owner message");
  await act(async () =>
    resolveHistory({
      thread_id: "shared-thread",
      next_before_id: null,
      messages: [
        {
          ...next.messages[0],
          id: "old",
          content: { text: "old owner message" },
        },
      ],
      has_more: false,
    }),
  );
  expect(screen.queryByText("old owner message")).not.toBeInTheDocument();
  expect(screen.getByText("new owner message")).toBeVisible();
});

test("stale approval failure is ignored after owner changes", async () => {
  const { api, snapshot } = await fixture();
  snapshot.approvals = [
    {
      id: "approval",
      run_id: "run",
      state: "pending",
      kind: "command",
      target: "fixture command",
      detail: "fixture",
    },
  ];
  let rejectApproval!: (error: unknown) => void;
  api.threadApproval = vi.fn(
    () =>
      new Promise((_resolve, reject) => {
        rejectApproval = reject;
      }),
  );
  api.threadSnapshot = vi
    .fn()
    .mockImplementation(async (id) =>
      id === "one" ? snapshot : { ...snapshot, approvals: [] },
    );
  const view = render(
    <ConsoleChat api={api} deviceId="one" threadId="shared-thread" />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "批准" }));
  expect(api.threadApproval).toHaveBeenCalledWith(
    "one",
    expect.any(String),
    "shared-thread",
    "approval",
    true,
  );
  view.rerender(
    <ConsoleChat api={api} deviceId="two" threadId="shared-thread" />,
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "批准" }),
    ).not.toBeInTheDocument(),
  );
  await act(async () =>
    rejectApproval({ code: "network_error", message: "old approval failed" }),
  );
  expect(screen.queryByText("old approval failed")).not.toBeInTheDocument();
});
