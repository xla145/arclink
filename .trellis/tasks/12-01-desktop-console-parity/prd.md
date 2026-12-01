# Desktop console parity enhancements

## Goal

在 Console MVP（Rust 层 + UI 层）完成后，补齐与 iOS 客户端的功能差距。

**依赖**: desktop-console-ui

## Requirements

### R1 — 历史对话导入

- 浏览远程 Mac 上某路径下 Codex / Claude 的原生历史对话
- 以只读方式导入并显示（与 iOS ProjectDetailView 的 "桌面导入" 分类类似）
- 调用 `controller_list_agent_projects` 发现 → `get_thread_messages` 读取

### R2 — 目录选择器

- 创建项目时，支持浏览远程 Mac 的文件系统目录树
- 调用 `controller_list_directory` 递进浏览
- 支持新建目录（`controller_create_directory`）

### R3 — Git 分支与 Worktree

- 新建任务时可选择远程 Mac 上的 Git 分支
- 调用 `controller_list_git_branches` 获取分支列表
- 支持 "新建 Worktree" 模式（`controller_prepare_workspace`）

### R4 — Model 选择

- 创建对话时可选择 Agent 支持的模型列表
- 调用 `controller_list_agent_models` 获取
- 对话中可切换 model（`controller_thread_set_model`）

### R5 — Catalog 缓存

- 对远程设备的项目列表和对话列表做本地缓存（localStorage）
- 离线时显示缓存数据 + "离线" 标记
- 上线后增量刷新

### R6 — 通知

- Agent 请求审批时发送系统通知（macOS Notification Center）
- 对话状态变化通知（完成/失败）
- 通过 Tauri notification plugin 实现

### R7 — 本机回环配对

- 支持桌面端配对自己（本机 agentd）
- 对本机 Agent 也能使用 Console 的三栏控制界面
- 本机连接走 loopback，不经过 relay

## Acceptance Criteria

- [ ] 能浏览和查看远程 Mac 上的历史对话（只读）
- [ ] 创建项目时能浏览远程目录树
- [ ] 新建任务时能选择 Git 分支和 Worktree 模式
- [ ] 能在创建/切换时选择 Agent 模型
- [ ] 离线时显示缓存的项目和对话列表
- [ ] 审批到达时收到系统通知
- [ ] 能配对并控制本机 agentd
