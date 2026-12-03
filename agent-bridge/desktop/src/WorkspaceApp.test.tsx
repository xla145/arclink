import { expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceApp } from "./WorkspaceApp";
import { previewBridge, previewControllerBridge } from "./preview";
import { LOCAL_DEVICE_ID } from "./workspaceBridge";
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

  // Click thread to open in main canvas (single thread shows clean header without extra tab bar)
  await userEvent.click(
    screen.getByRole("button", { name: /检查桌面端控制台布局/ }),
  );
  expect(
    await screen.findByText("帮我检查 320×480 弹窗的滚动条问题。"),
  ).toBeVisible();

  // Cmd+W closes active conversation and returns to welcome state
  fireEvent.keyDown(window, { key: "w", metaKey: true });
  await waitFor(() =>
    expect(screen.getByLabelText("快捷键一览")).toBeVisible(),
  );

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

test("workspace supports switching between local Mac and remote Macs in one window", async () => {
  const remoteApi = previewControllerBridge("console");
  const localApi = previewBridge("managed");
  let localProjects: ManagedProject[] = await localApi.managedProjects();
  localApi.managedProjects = vi.fn(async () => localProjects);
  localApi.managedCreateProject = vi.fn(async (_cmd, path, name) => {
    const created: ManagedProject = {
      id: "local-proj-2",
      name,
      canonical_root: path,
      created_at: "now",
      updated_at: "now",
    };
    localProjects = [...localProjects, created];
    return created;
  });

  render(<WorkspaceApp api={remoteApi} localApi={localApi} />);

  // Defaults to local Mac when localApi is enabled and shows local projects
  expect(
    await screen.findByRole("button", { name: "ArcLink 示例项目" }),
  ).toBeVisible();
  expect(
    await screen.findByRole("button", { name: /检查项目构建/ }),
  ).toBeVisible();

  // Local device hides remote-only relay settings button
  expect(
    screen.queryByRole("button", { name: "设备中继设置" }),
  ).not.toBeInTheDocument();

  // Open local thread tab
  await userEvent.click(screen.getByRole("button", { name: /检查项目构建/ }));
  expect(
    await screen.findByText("检查构建配置，并解释需要修改的地方。"),
  ).toBeVisible();

  // Create a local project via local folder browser
  await userEvent.click(screen.getByTitle("新建项目 (⌘⇧N)"));
  expect(screen.getByLabelText("本地目录")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "选择目录" }));
  expect(await screen.findByText("选择本地目录")).toBeVisible();
  await userEvent.click(await screen.findByRole("button", { name: /project/ }));
  await userEvent.click(
    await screen.findByRole("button", { name: "选择 「project」" }),
  );
  expect(screen.getByLabelText("本地目录")).toHaveValue("/Users/demo/project");
  await userEvent.click(screen.getByRole("button", { name: "创建项目" }));
  expect(localApi.managedCreateProject).toHaveBeenCalledWith(
    expect.any(String),
    "/Users/demo/project",
    "project",
  );

  // Switch to remote Mac and open a remote thread tab alongside local tab
  await userEvent.selectOptions(
    screen.getByLabelText("切换工作区设备"),
    "preview-mac-1",
  );
  expect(
    await screen.findByRole("button", { name: "arclink-desktop" }),
  ).toBeVisible();
  await userEvent.click(
    await screen.findByRole("button", { name: /检查桌面端控制台布局/ }),
  );
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  expect(
    await screen.findByText("帮我检查 320×480 弹窗的滚动条问题。"),
  ).toBeVisible();

  const [localTab, remoteTab] = screen.getAllByRole("tab");
  const header = within(screen.getByRole("banner"));
  expect(header.queryByText("检查桌面端控制台布局")).not.toBeInTheDocument();
  expect(remoteTab).toHaveAttribute("aria-selected", "true");
  remoteTab.focus();
  await userEvent.keyboard("{ArrowLeft}");
  expect(localTab).toHaveFocus();
  expect(localTab).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{End}");
  expect(remoteTab).toHaveFocus();
  expect(remoteTab).toHaveAttribute("aria-selected", "true");
  await userEvent.tab();
  expect(
    screen.getByRole("button", { name: "关闭 检查桌面端控制台布局" }),
  ).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  expect(header.getByText("检查项目构建")).toBeVisible();
  expect(screen.getByRole("banner")).toHaveFocus();

  // Switch back to local device via select
  await userEvent.selectOptions(
    screen.getByLabelText("切换工作区设备"),
    LOCAL_DEVICE_ID,
  );
  expect(
    await screen.findByRole("button", { name: "ArcLink 示例项目" }),
  ).toBeVisible();
});

test("workspace supports on-demand sidebar search/filter and floating right panel", async () => {
  const api = previewControllerBridge("console");
  const baseThreads = await api.listThreads("preview-mac-1", "preview-proj-1");
  api.listThreads = vi.fn(async () => [
    { ...baseThreads[0], id: "t-idle", title: "已完成任务", status: "idle" },
    { ...baseThreads[0], id: "t-run", title: "正在跑单测", status: "running" },
    {
      ...baseThreads[0],
      id: "t-wait",
      title: "等待批准命令",
      status: "waiting_approval",
    },
  ]);

  render(<WorkspaceApp api={api} />);

  expect(await screen.findByRole("button", { name: /正在跑单测/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /等待批准命令/ })).toBeVisible();

  // Open on-demand search & status filter controls in sidebar
  await userEvent.click(screen.getByRole("button", { name: "筛选对话" }));

  // Filter to "进行中"
  await userEvent.click(screen.getByRole("button", { name: /进行中/ }));
  expect(screen.getByRole("button", { name: /正在跑单测/ })).toBeVisible();
  expect(screen.queryByRole("button", { name: /已完成任务/ })).not.toBeInTheDocument();

  // Filter to "待处理"
  await userEvent.click(screen.getByRole("button", { name: /待处理/ }));
  expect(screen.getByRole("button", { name: /等待批准命令/ })).toBeVisible();
  expect(screen.queryByRole("button", { name: /正在跑单测/ })).not.toBeInTheDocument();

  // Back to "全部"
  await userEvent.click(screen.getByRole("button", { name: "全部" }));
  expect(screen.getByRole("button", { name: /已完成任务/ })).toBeVisible();

  // Floating right panel can switch to embedded browser view
  await userEvent.click(screen.getByRole("button", { name: "嵌入式浏览器预览" }));
  expect(await screen.findByLabelText("内置浏览器预览")).toBeVisible();
});

test("compact workspace opens the right tools on demand and restores focus on close", async () => {
  const viewport = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal("matchMedia", vi.fn(() => viewport));
  try {
    render(<WorkspaceApp api={previewControllerBridge("console")} />);

    const tools = await screen.findByRole("button", { name: "显示右侧面板" });
    expect(tools).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("右侧多标签工作台")).not.toBeVisible();
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");

    await userEvent.click(tools);
    expect(screen.getByLabelText("右侧多标签工作台")).toBeVisible();
    expect(screen.getByRole("main", { hidden: true })).toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "关闭右侧工具" })).toHaveFocus();

    const browser = screen.getByRole("button", { name: "嵌入式浏览器预览" });
    await userEvent.click(browser);
    expect(browser).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("内置浏览器预览")).toBeVisible();

    act(() => {
      viewport.matches = false;
      viewport.dispatchEvent(new Event("change"));
    });
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
    expect(screen.getByLabelText("内置浏览器预览")).toBeVisible();

    act(() => {
      viewport.matches = true;
      viewport.dispatchEvent(new Event("change"));
    });
    await userEvent.keyboard("{Escape}");
    expect(screen.getByLabelText("右侧多标签工作台")).not.toBeVisible();
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
    expect(browser).toHaveFocus();

    await userEvent.click(tools);
    await userEvent.click(screen.getByRole("button", { name: "关闭工作区工具面板" }));
    expect(screen.getByLabelText("右侧多标签工作台")).not.toBeVisible();
    expect(tools).toHaveFocus();
  } finally {
    vi.unstubAllGlobals();
  }
});
