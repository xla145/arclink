import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ComposerVoice } from "./ComposerVoice";

type Request = NonNullable<
  React.ComponentProps<typeof ComposerVoice>["request"]
>;

function Fixture({
  active = true,
  request,
}: {
  active?: boolean;
  request: Request;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("解释：旧内容。");
  return (
    <>
      <textarea
        ref={textareaRef}
        aria-label="草稿"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button type="button">其他操作</button>
      <ComposerVoice
        active={active}
        textareaRef={textareaRef}
        onInsert={setDraft}
        request={request}
      />
    </>
  );
}

afterEach(() => vi.useRealTimers());

test("recording stops and inserts transcription at the captured selection", async () => {
  const request = vi
    .fn<Request>()
    .mockResolvedValueOnce({ phase: "recording" })
    .mockResolvedValueOnce({ phase: "complete", text: "新的内容" })
    .mockResolvedValueOnce({ phase: "cancelled" });
  render(<Fixture request={request} />);
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "草稿",
  });
  draft.setSelectionRange(3, 6);
  fireEvent.click(screen.getByRole("button", { name: "语音输入" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "停止录音并转写" }),
  );
  await screen.findByRole("button", { name: "语音输入" });
  expect(draft).toHaveValue("解释：新的内容。");
  expect(screen.getByRole("status")).toHaveTextContent("已填入草稿");
  expect(request.mock.calls.map(([, action]) => action)).toEqual([
    "start",
    "stop",
    "cancel",
  ]);
});

test("a completed recording preserves draft edits and focus moved elsewhere", async () => {
  let finish!: (result: Awaited<ReturnType<Request>>) => void;
  const request = vi
    .fn<Request>()
    .mockResolvedValueOnce({ phase: "recording" })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({ phase: "cancelled" });
  render(<Fixture request={request} />);
  fireEvent.click(screen.getByRole("button", { name: "语音输入" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "停止录音并转写" }),
  );
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "草稿",
  });
  fireEvent.change(draft, { target: { value: "已编辑：" } });
  draft.setSelectionRange(draft.value.length, draft.value.length);
  const other = screen.getByRole("button", { name: "其他操作" });
  other.focus();
  await act(async () => {
    finish({ phase: "complete", text: "补充" });
  });
  await act(async () => {
    await new Promise(requestAnimationFrame);
  });
  expect(draft).toHaveValue("已编辑：补充");
  expect(other).toHaveFocus();
});

test("a late recognition result is ignored after switching out of the conversation", async () => {
  let finish: ((result: Awaited<ReturnType<Request>>) => void) | undefined;
  const request = vi
    .fn<Request>()
    .mockResolvedValueOnce({ phase: "recording" })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({ phase: "cancelled" });
  const view = render(<Fixture request={request} />);
  fireEvent.click(screen.getByRole("button", { name: "语音输入" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "停止录音并转写" }),
  );
  view.rerender(<Fixture active={false} request={request} />);
  await act(async () => {
    finish?.({ phase: "complete", text: "不应插入" });
  });
  expect(screen.getByRole("textbox", { name: "草稿" })).toHaveValue(
    "解释：旧内容。",
  );
  expect(request.mock.calls.map(([, action]) => action)).toEqual([
    "start",
    "stop",
    "cancel",
  ]);
});
