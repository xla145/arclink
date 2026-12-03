import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { BrowserStatus, NativeBrowserApi } from "../nativeBrowser";
import { EmbeddedBrowserPane } from "./EmbeddedBrowserPane";

const defaults: BrowserStatus = {
  url: null,
  title: null,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: null,
};

function browserFixture() {
  const states = new Map<string, BrowserStatus>();
  const api = {
    navigate: vi.fn<NativeBrowserApi["navigate"]>(async (id, url) => {
      states.set(id, { ...defaults, url, title: new URL(url).host });
    }),
    history: vi.fn<NativeBrowserApi["history"]>(async (id, action) => {
      if (action === "reload") {
        states.set(id, { ...states.get(id)!, error: null });
      } else {
        const back = action === "back";
        states.set(id, {
          ...defaults,
          url: back
            ? "https://example.com/previous"
            : "https://example.com/current",
          title: back ? "Previous" : "Current",
          canGoBack: !back,
          canGoForward: back,
        });
      }
    }),
    viewport: vi.fn<NativeBrowserApi["viewport"]>(async () => {}),
    close: vi.fn<NativeBrowserApi["close"]>(async () => {}),
    status: vi.fn<NativeBrowserApi["status"]>(
      async (id) => states.get(id) ?? defaults,
    ),
  };
  return { api, states };
}

async function enterAddress(url: string) {
  const field = screen.getByRole("textbox", { name: "浏览器地址栏" });
  await userEvent.clear(field);
  await userEvent.type(field, url);
  await userEvent.keyboard("{Enter}");
}

test("opens a native view, sizes device presets, switches tabs and hides for overlays", async () => {
  const { api } = browserFixture();
  const sendContext = vi.fn();
  const { rerender, unmount } = render(
    <EmbeddedBrowserPane browserApi={api} onSendContextToChat={sendContext} />,
  );
  const stage = screen.getByLabelText("网页视口");
  const rect = new DOMRect(100, 80, 500, 500);
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(stage, "getClientRects").mockReturnValue([
    rect,
  ] as unknown as DOMRectList);

  await enterAddress("localhost:5173");
  const [first] = api.navigate.mock.calls[0];
  expect(api.navigate).toHaveBeenCalledWith(first, "http://localhost:5173/");
  await waitFor(() =>
    expect(api.viewport).toHaveBeenLastCalledWith(
      first,
      { x: 101, y: 81, width: 498, height: 498 },
      1,
    ),
  );
  expect(stage.querySelector("iframe")).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "手机" }));
  await waitFor(() =>
    expect(api.viewport.mock.lastCall?.[1]?.width).toBeCloseTo(
      390 * (498 / 844),
    ),
  );
  expect(api.viewport.mock.lastCall?.[1]?.height).toBeCloseTo(498);
  await userEvent.click(screen.getByRole("button", { name: "添加到对话草稿" }));
  expect(sendContext).toHaveBeenCalledWith(
    expect.stringContaining("http://localhost:5173/"),
  );

  await userEvent.click(screen.getByRole("button", { name: "新建浏览器标签" }));
  await waitFor(() =>
    expect(api.viewport).toHaveBeenLastCalledWith(null, null, 1),
  );
  await enterAddress("https://example.com");
  const [second] = api.navigate.mock.calls[1];
  expect(second).not.toBe(first);
  await userEvent.click(
    await screen.findByRole("button", { name: "localhost:5173" }),
  );
  await waitFor(() => expect(api.viewport.mock.lastCall?.[0]).toEqual(first));
  await userEvent.click(
    screen.getByRole("button", { name: "关闭 example.com" }),
  );
  await waitFor(() => expect(api.close).toHaveBeenCalledWith(second));
  expect(api.close).not.toHaveBeenCalledWith(first);

  rerender(<EmbeddedBrowserPane browserApi={api} visible={false} />);
  await waitFor(() =>
    expect(api.viewport).toHaveBeenLastCalledWith(null, null, 1),
  );
  expect(api.close).not.toHaveBeenCalledWith(first);

  unmount();
  await waitFor(() => expect(api.close).toHaveBeenCalledWith(first));
  expect(api.close).toHaveBeenCalledTimes(2);
});

test("uses native history and reports navigation errors; rejects non-web addresses", async () => {
  const { api, states } = browserFixture();
  render(<EmbeddedBrowserPane browserApi={api} />);
  await enterAddress("file:///tmp/example");
  expect(screen.getByRole("alert")).toHaveTextContent("HTTP");
  expect(api.navigate).not.toHaveBeenCalled();

  await enterAddress("example.com/current");
  const [id] = api.navigate.mock.calls[0];
  states.set(id, {
    ...defaults,
    url: "https://example.com/current",
    canGoBack: true,
  });

  const back = screen.getByRole("button", { name: "返回上一页" });
  await waitFor(() => expect(back).toBeEnabled());
  await userEvent.click(back);
  const forward = screen.getByRole("button", { name: "前往下一页" });
  await waitFor(() => expect(forward).toBeEnabled());
  await userEvent.click(forward);
  expect(api.history.mock.calls).toEqual([
    [id, "back"],
    [id, "forward"],
  ]);

  states.set(id, {
    ...defaults,
    url: "https://example.com/current",
    error: "连接失败",
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("连接失败");
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(api.history).toHaveBeenLastCalledWith(id, "reload");
});

test("an unmount during native creation still closes the created tab", async () => {
  const { api } = browserFixture();
  let finish!: () => void;
  api.navigate.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const { unmount } = render(<EmbeddedBrowserPane browserApi={api} />);
  fireEvent.change(screen.getByRole("textbox", { name: "浏览器地址栏" }), {
    target: { value: "example.com" },
  });
  fireEvent.submit(
    screen.getByRole("textbox", { name: "浏览器地址栏" }).closest("form")!,
  );
  await waitFor(() => expect(api.navigate).toHaveBeenCalled());
  const [id] = api.navigate.mock.calls[0];
  unmount();
  finish();
  await waitFor(() => expect(api.close).toHaveBeenCalledWith(id));
});
