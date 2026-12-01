# Desktop console UI

## Goal

在现有 React 前端中新增 Console 视图——三栏布局的远程控制界面，通过 `controller_*` Tauri commands 连接并操控远程 Mac 上的 Agent。

**依赖**: desktop-console-rust（Tauri commands 层必须先就位）

## Requirements

### R1 — Console 入口与导航

在现有 App shell 的 tab 栏新增 "控制台" tab（或顶部模式切换），进入 Console 视图：

- Console 与现有面板（设备/Agent/设置）平级切换
- Console 视图使用独立的三栏布局：
  - **左栏（设备/项目）** — 已配对设备列表 → 展开设备下的项目列表
  - **中栏（对话列表）** — 选中项目后显示该项目的 managed threads
  - **右栏（详情）** — 对话聊天 / 审批详情 / 终端输出

### R2 — 设备管理

**设备列表（左栏上部）：**
- 显示所有已配对远程 Mac，每个设备显示：名称、连接状态指示灯（在线/连接中/离线）、连接方式（直连/中继）
- 监听 `controller-device-state` event 实时更新状态
- 右键/更多菜单：重命名、断开连接、移除设备

**配对流程：**
- "配对新设备" 按钮 → 弹出配对面板
- 输入框：粘贴邀请 JSON
- 显示配对进度（连接中 → 握手中 → 等待对方批准 → 完成）
- 配对成功后自动加入设备列表并连接

### R3 — 项目浏览

选中设备后，左栏下部显示该设备上的项目：

- 调用 `controller_list_projects` + `controller_list_agent_projects` 获取项目
- 每个项目显示：名称、路径（截断）、Agent 类型图标
- "新建项目" 入口：输入路径和名称，调用 `controller_create_project`
- 点击项目 → 中栏显示该项目的 managed threads

### R4 — 对话（Managed Thread Chat）

**对话列表（中栏）：**
- 调用 `controller_list_threads(project_id)` 获取
- 每条显示：标题、Provider（Codex/Claude）、状态（进行中/已完成/等待批准）
- "新建对话" 按钮：选择 Provider，输入标题
- 点击对话 → 右栏显示聊天视图

**聊天视图（右栏）：**
- 复用并扩展现有 `managedState.ts` 的 `applyThreadReplay` 逻辑
- 消息列表：区分 user / assistant / tool / summary / provider_switch 类型
- 实时同步：`controller_thread_snapshot` → `controller_thread_wait` 长轮询循环
- 消息输入框 + 发送按钮
- 运行中显示"停止执行"按钮（`controller_thread_interrupt`）
- Outcome-unknown 状态处理（与 ManagedWorkspace 现有逻辑一致）
- Provider 切换下拉（Codex / Claude）
- 加载更早消息（`controller_thread_history`）

**审批内嵌：**
- 对话中出现 pending approval 时，在消息流中显示审批卡片
- 卡片含：审批类型（命令执行/文件写入）、目标、详情代码块
- "批准" / "拒绝" 按钮

### R5 — 终端视图

从对话列表可切换到终端标签：

- 显示该设备上的活跃进程列表（`controller_list_processes`）
- 选中进程 → 右栏显示终端输出
- 通过 Tauri event (`controller-io-stdout`, `controller-io-stderr`) 实时渲染
- stdin 输入框（调用 `controller_write_stdin`）
- 启动/停止按钮（`controller_start_process` / `controller_stop_process`）
- 退出码显示

### R6 — 错误处理与断线体验

- 设备断线时对话区显示 "重新连接中" 状态
- 断线期间禁用发送/审批/终端输入
- 重连后自动恢复同步（从最后 sequence 继续 wait）
- 超时操作显示 "结果尚未确认" 状态

### R7 — 设计规范

- 复用现有 CSS 变量和组件风格（`panel`, `device-card`, `managed-*` 等 class）
- 三栏布局使用 CSS Grid，左栏 240px，中栏 280px，右栏弹性
- 移动端（window 窄于 768px）退化为单栏 + 返回按钮导航
- 暗色主题跟随系统（已有 `prefers-color-scheme` 支持）

## Acceptance Criteria

- [ ] App shell 有 "控制台" tab 入口
- [ ] 三栏布局正确显示，窄窗口退化为单栏
- [ ] 能在 UI 中粘贴邀请 JSON 配对远程 Mac
- [ ] 配对后设备出现在左栏，连接状态实时更新
- [ ] 能浏览远程设备的项目列表
- [ ] 能创建对话、发送消息并实时接收回复
- [ ] 能在聊天中处理审批（批准/拒绝）
- [ ] 能查看终端实时输出
- [ ] 断线时 UI 正确禁用交互并显示状态

## UI Reference

iOS 对应的核心视图映射：

| iOS 视图 | 桌面端三栏位置 | 关键交互 |
|---------|-------------|---------|
| HomeView (设备/项目列表) | 左栏 | 设备展开、项目点击 |
| ProjectDetailView (对话列表) | 中栏 | 对话筛选、新建 |
| ChatView / ManagedThreadView | 右栏 | 消息流、发送、审批 |
| ApprovalDetailView | 右栏（内嵌） | 审批卡片 |
| TerminalView | 右栏（切换标签） | stdout/stderr 渲染 |
