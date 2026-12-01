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
  const assertion = expect(controllerBridge.pairByCode("ABC-234")).rejects.toMatchObject({ code: "timeout" });
  await vi.advanceTimersByTimeAsync(210_000);
  await assertion;
  expect(native.invoke).toHaveBeenCalledTimes(1);
});
