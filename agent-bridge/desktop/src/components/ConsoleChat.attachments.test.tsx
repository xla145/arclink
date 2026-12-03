import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { previewBridge, previewControllerBridge } from "../preview";
import type { ThreadReplay } from "../types";
import { createWorkspaceBridge, LOCAL_DEVICE_ID } from "../workspaceBridge";
import { ConsoleChat } from "./ConsoleChat";

const never = () => new Promise<never>(() => {});
const imageBytes = Uint8Array.of(255, 216, 255, 217);
const imageBase64 = "/9j/2Q==";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockJpegEncoding() {
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 3000;
      naturalHeight = 1000;
      onload: (() => void) | null = null;
      set src(_source: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
    fillRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementationOnce((done) => {
      done(new Blob([new Uint8Array(110 * 1024)], { type: "image/jpeg" }));
    })
    .mockImplementation((done) => {
      done(new Blob([imageBytes], { type: "image/jpeg" }));
    });
  return { drawImage, encode };
}

function imageFile(name: string) {
  return new File([imageBytes], name, { type: "image/png" });
}

function chooseFiles(...files: File[]) {
  fireEvent.change(screen.getByLabelText("选择对话附件"), {
    target: { files },
  });
}

async function remoteFixture() {
  const api = previewControllerBridge("console");
  const snapshot = await api.threadSnapshot("remote", "thread");
  api.threadSnapshot = vi.fn().mockResolvedValue(snapshot);
  api.threadWait = vi.fn(never);
  api.threadSend = vi.fn().mockResolvedValue({});
  return { api, snapshot };
}

test("selects UTF-8 files, drops another, removes one, and sends an attachment-only message", async () => {
  const { api, snapshot } = await remoteFixture();
  const long = new File(["x".repeat(65 * 1024)], "long.txt", {
    type: "text/plain",
  });
  const file = new File(["\u5f00\u59cb\n```\n\u7ed3\u675f"], "notes.md", {
    type: "text/markdown",
  });
  render(
    <ConsoleChat api={api} deviceId="remote" threadId={snapshot.thread.id} />,
  );
  const input = await screen.findByRole("textbox");
  chooseFiles(file, long);
  expect(await screen.findByText("notes.md")).toBeVisible();
  expect(await screen.findByRole("alert")).toHaveTextContent("超过 64 KB");

  fireEvent.drop(input, {
    dataTransfer: { types: ["Files"], files: [new File(["drop"], "drop.txt")] },
  });
  expect(await screen.findByText("drop.txt")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "移除附件 drop.txt" }));
  fireEvent.click(screen.getByRole("button", { name: "发送" }));

  expect(api.threadSend).toHaveBeenCalledOnce();
  expect(vi.mocked(api.threadSend).mock.calls[0][4]).toBe(
    "[附件: notes.md]\n````\n开始\n```\n结束\n````",
  );
  await waitFor(() =>
    expect(screen.queryByLabelText("待发送附件")).not.toBeInTheDocument(),
  );
});

test("compresses a pasted image, sends the resulting JPEG via the local bridge, and renders it from history", async () => {
  const { drawImage, encode } = mockJpegEncoding();
  const local = previewBridge("managed");
  const snapshot = await local.managedSnapshot("preview-thread");
  const history = {
    id: "image-history",
    thread_id: snapshot.thread.id,
    run_id: null,
    client_message_id: null,
    role: "user",
    content: { images: [imageBase64, "https://invalid.example/image"] },
    revision: "1",
  };
  local.managedSnapshot = vi.fn(async () => ({
    ...snapshot,
    has_older_messages: true,
  }));
  local.managedHistory = vi.fn(async () => ({
    thread_id: snapshot.thread.id,
    messages: [history],
    has_more: false,
    next_before_id: null,
  }));
  local.managedWait = vi.fn(never);
  local.managedSend = vi.fn().mockResolvedValue({});
  const api = createWorkspaceBridge(previewControllerBridge("console"), local);
  render(
    <ConsoleChat
      api={api}
      deviceId={LOCAL_DEVICE_ID}
      threadId={snapshot.thread.id}
      isLocal
    />,
  );
  const input = await screen.findByRole("textbox");
  fireEvent.paste(input, {
    clipboardData: { files: [imageFile("clipboard.png")] },
  });

  expect(
    await screen.findByRole("img", { name: "clipboard.png" }),
  ).toHaveAttribute("src", `data:image/jpeg;base64,${imageBase64}`);
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1536, 512);
  expect(encode.mock.calls.map((args) => args[2])).toEqual([0.8, 0.65]);
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  await waitFor(() =>
    expect(local.managedSend).toHaveBeenCalledWith(
      expect.any(String),
      snapshot.thread.id,
      expect.any(String),
      "",
      snapshot.thread.revision,
      [imageBase64],
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
  expect(
    await screen.findByRole("img", { name: "消息图片 1" }),
  ).toHaveAttribute("src", `data:image/jpeg;base64,${imageBase64}`);
  expect(
    screen.queryByRole("img", { name: "消息图片 2" }),
  ).not.toBeInTheDocument();
});

test("explains an old remote's image restriction while allowing text attachments", async () => {
  const { api, snapshot } = await remoteFixture();
  api.describeEnvironment = vi.fn(async () => ({
    environment_id: "old-host",
    capabilities: [],
  }));
  render(
    <ConsoleChat api={api} deviceId="remote" threadId={snapshot.thread.id} />,
  );
  await screen.findByRole("textbox");

  chooseFiles(imageFile("old.png"), new File(["ok"], "ok.txt"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "请更新远程 ArcLink",
  );
  expect(
    screen.queryByRole("img", { name: "old.png" }),
  ).not.toBeInTheDocument();
  expect(screen.getByText("ok.txt")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  expect(vi.mocked(api.threadSend).mock.calls[0]).toHaveLength(6);
});

test("sends a queued remote image once and reconciles its timeout without clearing a newer active draft", async () => {
  mockJpegEncoding();
  const { api, snapshot } = await remoteFixture();
  const run = {
    id: "active-run",
    thread_id: snapshot.thread.id,
    status: "running",
    revision: "1",
  };
  api.threadSnapshot = vi.fn(async () => ({ ...snapshot, runs: [run] }));
  let completeRun!: (replay: ThreadReplay) => void;
  let receiveMessage!: (replay: ThreadReplay) => void;
  api.threadWait = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeRun = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          receiveMessage = resolve;
        }),
    )
    .mockImplementation(never);
  api.threadSend = vi
    .fn()
    .mockRejectedValue({ code: "timeout", message: "timeout" });
  render(
    <ConsoleChat api={api} deviceId="remote" threadId={snapshot.thread.id} />,
  );
  const input = await screen.findByRole("textbox");
  chooseFiles(imageFile("queued.png"));
  await screen.findByRole("img", { name: "queued.png" });
  fireEvent.click(screen.getByRole("button", { name: "排队发送" }));
  expect(screen.getByText("queued.png")).toBeVisible();
  expect(screen.queryByLabelText("待发送附件")).not.toBeInTheDocument();
  expect(api.threadSend).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: "next draft" } });
  chooseFiles(new File(["next content"], "next.txt"));
  await screen.findByText("next.txt");
  const nextCursor = (BigInt(snapshot.sequence) + 1n).toString();
  await act(async () =>
    completeRun({
      environment_id: snapshot.environment_id,
      thread_id: snapshot.thread.id,
      sequence: nextCursor,
      has_more: false,
      events: [
        {
          sequence: nextCursor,
          event_type: "run.updated",
          aggregate_id: run.id,
          schema_version: 1,
          payload: { ...run, status: "completed", revision: "2" },
        },
      ],
    }),
  );
  expect(
    await screen.findByText("发送结果尚未确认，请等待同步。"),
  ).toBeVisible();
  const [[device, , thread, clientMessage, text, , images]] = vi.mocked(
    api.threadSend,
  ).mock.calls;
  expect([device, thread, text, images]).toEqual([
    "remote",
    snapshot.thread.id,
    "",
    [imageBase64],
  ]);

  const messageCursor = (BigInt(nextCursor) + 1n).toString();
  await act(async () =>
    receiveMessage({
      environment_id: snapshot.environment_id,
      thread_id: snapshot.thread.id,
      sequence: messageCursor,
      has_more: false,
      events: [
        {
          sequence: messageCursor,
          event_type: "message.created",
          aggregate_id: "received",
          schema_version: 1,
          payload: {
            id: "received",
            thread_id: snapshot.thread.id,
            run_id: run.id,
            role: "user",
            client_message_id: clientMessage,
            content: { images: [imageBase64] },
            revision: "1",
          },
        },
      ],
    }),
  );
  expect(await screen.findByRole("img", { name: "消息图片 1" })).toBeVisible();
  expect(screen.queryByText("queued.png")).not.toBeInTheDocument();
  expect(
    within(screen.getByLabelText("待发送附件")).getByText("next.txt"),
  ).toBeVisible();
  expect(input).toHaveValue("next draft");
  expect(api.threadSend).toHaveBeenCalledOnce();
});
