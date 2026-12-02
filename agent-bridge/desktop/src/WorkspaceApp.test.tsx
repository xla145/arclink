import { expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceApp } from "./WorkspaceApp";
import { previewControllerBridge } from "./preview";
import type { ManagedProject } from "./types";

test("workspace shows project tree, opens thread tab, and supports Cmd+W / Cmd+K", async () => {
  const api = previewControllerBridge("console");
  render(<WorkspaceApp api={api} />);

  // Project tree loads and expands first project automatically
  expect(
    await screen.findByRole("button", { name: "arclink-desktop" }),
  ).toBeVisible();
  expect(
    await screen.findByRole("button", { name: /检查桌面端控制台布局/ }),
  ).toBeVisible();

  // Welcome state shows shortcuts card before opening a tab
  expect(screen.getByLabelText("快捷键一览")).toBeVisible();

  // Click thread to open a tab in main canvas
  await userEvent.click(
    screen.getByRole("button", { name: /检查桌面端控制台布局/ }),
  );
  expect(
    await screen.findByRole("tab", { name: "检查桌面端控制台布局" }),
  ).toHaveAttribute("aria-selected", "true");
  expect(
    await screen.findByText("帮我检查 320×480 弹窗的滚动条问题。"),
  ).toBeVisible();

  // Cmd+W closes active tab and returns to welcome state
  fireEvent.keyDown(window, { key: "w", metaKey: true });
  await waitFor(() =>
    expect(
      screen.queryByRole("tab", { name: "检查桌面端控制台布局" }),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByLabelText("快捷键一览")).toBeVisible();

  // Cmd+K opens quick switcher palette
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  expect(screen.getByRole("dialog", { name: "快速切换" })).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(
    screen.queryByRole("dialog", { name: "快速切换" }),
  ).not.toBeInTheDocument();
});

test("creating a project lets the user browse remote directories and auto-fills name", async () => {
  const api = previewControllerBridge("console");
  let projects: ManagedProject[] = await api.listProjects("preview-mac-1");
  api.listProjects = vi.fn(async () => projects);
  api.createProject = vi.fn(async (_deviceId, _cmd, path, name) => {
    const created: ManagedProject = {
      id: "proj-all-work",
      name,
      canonical_root: path,
      created_at: "now",
      updated_at: "now",
    };
    projects = [...projects, created];
    return created;
  });

  render(<WorkspaceApp api={api} />);
  await screen.findByRole("button", { name: "arclink-desktop" });

  await userEvent.click(screen.getByTitle("新建项目 (⌘⇧N)"));
  expect(screen.getByRole("dialog", { name: "新建项目" })).toBeVisible();

  // Open RemoteFolderPicker
  await userEvent.click(screen.getByRole("button", { name: "选择目录" }));
  await userEvent.click(
    await screen.findByRole("button", { name: "workspace" }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: /all-work/ }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "选择 「all-work」" }),
  );

  expect(screen.getByLabelText("远程目录")).toHaveValue(
    "/Users/demo/workspace/all-work",
  );
  expect(screen.getByLabelText("项目名称")).toHaveValue("all-work");

  await userEvent.click(screen.getByRole("button", { name: "创建项目" }));
  expect(api.createProject).toHaveBeenCalledWith(
    "preview-mac-1",
    expect.any(String),
    "/Users/demo/workspace/all-work",
    "all-work",
  );
  expect(
    await screen.findByRole("button", { name: "all-work" }),
  ).toBeVisible();
});
