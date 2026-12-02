import { afterEach, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConsoleChat } from "./ConsoleChat";
import { previewControllerBridge } from "../preview";
import type { ThreadHistory, ThreadReplay, ThreadSnapshot } from "../types";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const never = () => new Promise<never>(() => {});
afterEach(() => vi.useRealTimers());

test("late history from another Mac with the same thread ID cannot enter the new snapshot", async () => {
  const { api, snapshot } = await fixture();
  const history = deferred<ThreadHistory>();
  api.threadSnapshot = vi.fn(async () => ({ ...snapshot, messages: [], has_older_messages: true }));
  api.threadHistory = vi.fn(() => history.promise);
  const { rerender } = render(<ConsoleChat api={api} deviceId="mac-a" threadId={snapshot.thread.id} />);
  fireEvent.click(await screen.findByRole("button", { name: "加载更早消息" }));
  rerender(<ConsoleChat api={api} deviceId="mac-b" threadId={snapshot.thread.id} />);
  await waitFor(() => expect(api.threadWait).toHaveBeenCalledTimes(2));
  await act(async () => history.resolve({ thread_id: snapshot.thread.id, messages: snapshot.messages, has_more: false, next_before_id: null }));
  expect(screen.queryByText(snapshot.messages[0].content.text!)).not.toBeInTheDocument();
});

test("changing remote identity resets busy and an old send cannot release the new send lock", async () => {
  const { api, snapshot } = await fixture();
  const oldSend = deferred<unknown>();
  const newSend = deferred<unknown>();
  api.threadSend = vi.fn().mockImplementationOnce(() => oldSend.promise).mockImplementationOnce(() => newSend.promise);
  const { rerender } = render(<ConsoleChat api={api} deviceId="mac-a" threadId={snapshot.thread.id} />);
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "task A" } });
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  rerender(<ConsoleChat api={api} deviceId="mac-b" threadId={snapshot.thread.id} />);
  await waitFor(() => expect(api.threadWait).toHaveBeenCalledTimes(2));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "task B" } });
  expect(screen.getByRole("button", { name: "发送" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  await act(async () => oldSend.resolve({}));
  expect(screen.getByRole("button", { name: "发送中" })).toBeDisabled();
  expect(screen.getByRole("textbox")).toHaveValue("task B");
  expect(api.threadSend).toHaveBeenCalledTimes(2);
  await act(async () => newSend.resolve({}));
});

test("late history errors from the previous remote do not replace the new remote state", async () => {
  const { api, snapshot } = await fixture();
  const history = deferred<ThreadHistory>();
  api.threadSnapshot = vi.fn(async () => ({ ...snapshot, has_older_messages: true }));
  api.threadHistory = vi.fn(() => history.promise);
  const { rerender } = render(<ConsoleChat api={api} deviceId="mac-a" threadId={snapshot.thread.id} />);
  fireEvent.click(await screen.findByRole("button", { name: "加载更早消息" }));
  rerender(<ConsoleChat api={api} deviceId="mac-b" threadId={snapshot.thread.id} />);
  await waitFor(() => expect(api.threadWait).toHaveBeenCalledTimes(2));
  await act(async () => history.reject({ code: "network_error", message: "old Mac failed" }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test.each(["receipt", "replay"])("a send %s preserves a newer draft typed while delivery is pending", async (completion) => {
  const { api, snapshot } = await fixture();
  const send = deferred<unknown>();
  const replay = deferred<ThreadReplay>();
  api.threadSend = vi.fn(() => send.promise);
  api.threadWait = vi.fn().mockImplementationOnce(() => replay.promise).mockImplementation(never);
  render(<ConsoleChat api={api} deviceId="mac-a" threadId={snapshot.thread.id} />);
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "submitted task" } });
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "next task draft" } });
  if (completion === "receipt") {
    await act(async () => send.resolve({}));
  } else {
    await act(async () => send.reject({ code: "outcome_unknown", message: "not confirmed" }));
    const clientMessageId = vi.mocked(api.threadSend).mock.calls[0][3];
    await act(async () => replay.resolve({ environment_id: snapshot.environment_id, thread_id: snapshot.thread.id, sequence: "2", events: [{ sequence: "2", aggregate_id: "received", event_type: "message.created", schema_version: 1, payload: { id: "received", thread_id: snapshot.thread.id, run_id: null, client_message_id: clientMessageId, role: "user", content: { text: "submitted task" }, revision: "1" } }], has_more: false }));
  }
  expect(screen.getByRole("textbox")).toHaveValue("next task draft");
  expect(api.threadSend).toHaveBeenCalledTimes(1);
});

async function fixture() {
  const api = previewControllerBridge("console");
  const snapshot = await api.threadSnapshot("mac-a", "thread-a");
  api.threadSnapshot = vi.fn(async () => snapshot);
  api.threadWait = vi.fn(never);
  return { api, snapshot };
}

test("initial snapshot failures are visible instead of an endless unlabelled spinner", async () => {
  const { api } = await fixture();
  api.threadSnapshot = vi.fn().mockRejectedValue({ code: "protocol_error", message: "Receiving threads.snapshot response failed: stream closed" });
  render(<ConsoleChat api={api} deviceId="mac-a" threadId="thread-a" />);
  expect(await screen.findByRole("alert")).toHaveTextContent("protocol_error: Receiving threads.snapshot response failed: stream closed");
  expect(screen.getByText("对话同步失败，正在重试…")).toBeVisible();
});

test("callback identity changes preserve the draft and the single wait subscription", async () => {
  const { api } = await fixture();
  const onTitle = vi.fn();
  const props = { api, deviceId: "mac-a", threadId: "thread-a" };
  const { rerender } = render(<ConsoleChat {...props} onTitle={vi.fn()} />);
  const input = await screen.findByRole("textbox");
  fireEvent.change(input, { target: { value: "keep my draft" } });
  rerender(<ConsoleChat {...props} onTitle={onTitle} onStatus={vi.fn()} />);
  expect(input).toHaveValue("keep my draft");
  expect(api.threadSnapshot).toHaveBeenCalledTimes(1);
  expect(api.threadWait).toHaveBeenCalledTimes(1);
});

test("disconnect disables actions, retains messages/draft, and resumes from the last cursor", async () => {
  const { api, snapshot } = await fixture();
  const first = deferred<ThreadReplay>();
  api.threadWait = vi.fn().mockImplementationOnce(() => first.promise).mockImplementation(never);
  const props = { api, deviceId: "mac-a", threadId: snapshot.thread.id };
  const { rerender } = render(<ConsoleChat {...props} deviceConnected />);
  const input = await screen.findByRole("textbox");
  fireEvent.change(input, { target: { value: "preserved" } });
  rerender(<ConsoleChat {...props} deviceConnected={false} />);
  expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
  expect(screen.getByText(/重新连接中/)).toBeVisible();
  rerender(<ConsoleChat {...props} deviceConnected />);
  await waitFor(() => expect(api.threadWait).toHaveBeenCalledTimes(2));
  expect(api.threadSnapshot).toHaveBeenCalledTimes(1);
  expect(api.threadWait).toHaveBeenLastCalledWith("mac-a", snapshot.environment_id, snapshot.thread.id, snapshot.sequence);
  expect(input).toHaveValue("preserved");
  // Completion from the pre-disconnect wait must not overwrite the live state.
  await act(async () => first.resolve({ environment_id: snapshot.environment_id, thread_id: snapshot.thread.id, sequence: "99", events: [], has_more: false }));
  expect(api.threadWait).toHaveBeenCalledTimes(2);
});

test("transport failure retries wait rather than replacing the durable snapshot", async () => {
  const { api, snapshot } = await fixture();
  const replay = deferred<ThreadReplay>();
  const failure = deferred<ThreadReplay>();
  api.threadWait = vi.fn().mockImplementationOnce(() => replay.promise)
    .mockImplementationOnce(() => failure.promise).mockImplementation(never);
  render(<ConsoleChat api={api} deviceId="mac-a" threadId={snapshot.thread.id} />);
  await screen.findByRole("textbox");
  await act(async () => replay.resolve({ environment_id: snapshot.environment_id, thread_id: snapshot.thread.id, sequence: "9", events: [], has_more: false }));
  expect(api.threadWait).toHaveBeenLastCalledWith("mac-a", snapshot.environment_id, snapshot.thread.id, "9");
  vi.useFakeTimers();
  await act(async () => failure.reject({ code: "network_error", message: "offline" }));
  expect(screen.getByRole("alert")).toHaveTextContent("network_error: offline");
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(api.threadSnapshot).toHaveBeenCalledTimes(1);
  expect(api.threadWait).toHaveBeenCalledTimes(3);
  expect(api.threadWait).toHaveBeenLastCalledWith("mac-a", snapshot.environment_id, snapshot.thread.id, "9");
});

test("switching remote identity ignores an old pending snapshot", async () => {
  const { api, snapshot } = await fixture();
  const old = deferred<ThreadSnapshot>();
  api.threadSnapshot = vi.fn().mockImplementationOnce(() => old.promise).mockResolvedValue({ ...snapshot, messages: [] });
  const { rerender } = render(<ConsoleChat api={api} deviceId="mac-a" threadId={snapshot.thread.id} />);
  rerender(<ConsoleChat api={api} deviceId="mac-b" threadId={snapshot.thread.id} />);
  await screen.findByRole("textbox");
  await act(async () => old.resolve(snapshot));
  expect(screen.queryByText(snapshot.messages[0].content.text!)).not.toBeInTheDocument();
  expect(api.threadWait).toHaveBeenCalledExactlyOnceWith("mac-b", snapshot.environment_id, snapshot.thread.id, snapshot.sequence);
});

test("an uncertain send is not replayed and reconciles by client message ID", async () => {
  const { api, snapshot } = await fixture();
  const replay = deferred<ThreadReplay>();
  api.threadWait = vi.fn().mockImplementationOnce(() => replay.promise).mockImplementation(never);
  api.threadSend = vi.fn().mockRejectedValue({ code: "outcome_unknown", message: "not confirmed" });
  render(<ConsoleChat api={api} deviceId="mac-a" threadId={snapshot.thread.id} />);
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "one task" } });
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  expect(await screen.findByText("发送结果尚未确认，请等待同步。")).toBeVisible();
  expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
  const clientMessageId = vi.mocked(api.threadSend).mock.calls[0][3];
  await act(async () => replay.resolve({ environment_id: snapshot.environment_id, thread_id: snapshot.thread.id, sequence: "2", events: [{ sequence: "2", aggregate_id: "received", event_type: "message.created", schema_version: 1, payload: { id: "received", thread_id: snapshot.thread.id, run_id: null, client_message_id: clientMessageId, role: "user", content: { text: "one task" }, revision: "1" } }], has_more: false }));
  expect(screen.queryByText("发送结果尚未确认，请等待同步。")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox")).toHaveValue("");
  expect(api.threadSend).toHaveBeenCalledTimes(1);
});
