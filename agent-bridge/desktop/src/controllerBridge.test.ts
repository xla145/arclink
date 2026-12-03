import { afterEach, expect, test, vi } from "vitest";
import { controllerBridge } from "./controllerBridge";
const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: native.invoke }));
afterEach(() => { native.invoke.mockReset(); vi.useRealTimers(); });

test("pairing stays pending through the native approval window", async () => {
  vi.useFakeTimers();
  let resolve!: (value: unknown) => void;
  native.invoke.mockImplementation(() => new Promise(done => { resolve = done; }));
  const response = controllerBridge.pair("invitation");
  const settled = vi.fn();
  response.then(settled, settled);
  await vi.advanceTimersByTimeAsync(170_000);
  expect(settled).not.toHaveBeenCalled();
  resolve({ device_id: "paired" });
  await expect(response).resolves.toMatchObject({ device_id: "paired" });
  expect(native.invoke).toHaveBeenCalledTimes(1);
});

test("short-code deadline is bounded and never resubmits pairing", async () => {
  vi.useFakeTimers();
  native.invoke.mockImplementation(() => new Promise(() => {}));
  const assertion = expect(controllerBridge.pairByCode("ABC-234")).rejects.toMatchObject({ code: "outcome_unknown" });
  await vi.advanceTimersByTimeAsync(210_000);
  await assertion;
  expect(native.invoke).toHaveBeenCalledTimes(1);
});

test("snapshot and wait forward the remote device scope and string cursor unchanged", async () => {
  native.invoke.mockResolvedValue({});
  await controllerBridge.threadSnapshot("remote-a", "thread");
  expect(native.invoke).toHaveBeenLastCalledWith("controller_thread_snapshot", { deviceId: "remote-a", threadId: "thread" });
  await controllerBridge.threadWait("remote-b", "environment", "thread", "9007199254740993");
  expect(native.invoke).toHaveBeenLastCalledWith("controller_thread_wait", { deviceId: "remote-b", environmentId: "environment", threadId: "thread", afterSequence: "9007199254740993" });
});

test("mutation timeout is outcome_unknown and never automatically replays", async () => {
  vi.useFakeTimers();
  native.invoke.mockImplementation(() => new Promise<never>(() => {}));
  const assertion = expect(controllerBridge.threadSend("remote", "command", "thread", "message", "text", "1")).rejects.toMatchObject({ code: "outcome_unknown" });
  await vi.advanceTimersByTimeAsync(30_000);
  await assertion;
  expect(native.invoke).toHaveBeenCalledTimes(1);
});

test("pairing approval and long-poll negotiation do not expire at the short IPC deadline", async () => {
  vi.useFakeTimers();
  let complete!: (value: unknown) => void;
  native.invoke.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  const pair = controllerBridge.pair("synthetic invitation");
  await vi.advanceTimersByTimeAsync(140_000);
  complete({ device_id: "remote" });
  await expect(pair).resolves.toMatchObject({ device_id: "remote" });
  const wait = controllerBridge.threadWait("remote", "env", "thread", "1");
  await vi.advanceTimersByTimeAsync(40_000);
  complete({ sequence: "1" });
  await expect(wait).resolves.toMatchObject({ sequence: "1" });
});

test("read errors preserve the native code and method-specific detail", async () => {
  native.invoke.mockRejectedValue({ code: "protocol_error", message: "Receiving stream Hello failed: stream closed" });
  await expect(controllerBridge.listProjects("remote")).rejects.toEqual({ code: "protocol_error", message: "Receiving stream Hello failed: stream closed" });
});
