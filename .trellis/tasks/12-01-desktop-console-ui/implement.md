# Desktop console UI — Implementation Plan

## Checklist

### Phase 1: 基础框架

- [ ] **1.1** 新建 `controllerBridge.ts` — 封装所有 controller_* Tauri commands
  - **验证**: TypeScript 编译通过

- [ ] **1.2** 新建 `controllerTypes.ts` — ControllerDevice, ControllerDeviceEvent 等类型
  - **验证**: 类型正确导入

- [ ] **1.3** 提取共享工具到 `shared/labels.ts` 和 `shared/cache.ts`
  - 从 ManagedWorkspace 中提取 `providerLabel`, `statusText`, `active`, `cacheKey` 等
  - ManagedWorkspace 改为引用 shared 版本
  - **验证**: 现有 ManagedWorkspace 功能不变 + test 通过

- [ ] **1.4** App.tsx 新增 "控制台" tab
  - Tab 值: `"console"`
  - 条件渲染 `<ConsoleView />`
  - **验证**: UI 中可切换到控制台空白页

### Phase 2: 设备管理

- [ ] **2.1** `useControllerDevices` hook
  - 初始加载 `controllerBridge.listDevices()`
  - 监听 `controller-device-state` event 更新状态
  - 暴露 `pair()`, `removeDevice()`, `renameDevice()`
  - **验证**: hook 单元测试

- [ ] **2.2** `DevicePanel.tsx` — 左栏设备列表
  - 设备卡片：名称、状态点、连接方式
  - 更多按钮：重命名/断开/移除
  - **验证**: mock 数据下 UI 渲染正确

- [ ] **2.3** `PairSheet.tsx` — 配对面板
  - textarea 粘贴邀请 JSON
  - 配对进度显示
  - 成功/失败反馈
  - **验证**: 完整配对流程 UI

### Phase 3: 项目与对话列表

- [ ] **3.1** `useControllerProjects` hook
  - 选中设备后加载 `controllerBridge.listProjects(deviceId)`
  - 自动刷新（5s interval）
  - **验证**: hook 单元测试

- [ ] **3.2** `ProjectList.tsx` — 左栏项目列表
  - 项目行：名称 + Agent 图标
  - "新建项目" 表单
  - **验证**: 点击项目触发中栏更新

- [ ] **3.3** `ThreadPanel.tsx` — 中栏对话列表
  - 加载 `controllerBridge.listThreads(deviceId, projectId)`
  - 显示标题、Provider、状态
  - "新建对话" 表单（选 Provider + 标题）
  - **验证**: 对话列表正确渲染

### Phase 4: 对话聊天

- [ ] **4.1** `useControllerThread` hook（核心）
  - 复用 `applyThreadReplay` 从 `managedState.ts`
  - snapshot → wait 长轮询循环
  - send / interrupt / approve 方法
  - uncertain / pendingSwitch 状态处理
  - localStorage 缓存
  - **验证**: hook 单元测试 + 集成验证

- [ ] **4.2** `ConsoleChat.tsx` — 聊天视图
  - 消息列表（user / assistant / tool / summary / provider_switch 类型）
  - Markdown 渲染（可选 — MVP 先用 plain text + `<pre>` for code）
  - 消息底部自动滚动
  - **验证**: 消息正确分类渲染

- [ ] **4.3** `ApprovalCard.tsx` — 审批内嵌卡片
  - 显示审批类型、目标（命令/文件路径）、详情代码块
  - 批准/拒绝按钮
  - **验证**: 审批操作触发远程响应

- [ ] **4.4** `ChatComposer.tsx` — 输入区
  - textarea + 发送按钮
  - Cmd+Enter 快捷发送
  - 运行中/断线/uncertain 状态禁用
  - **验证**: 发送消息 → 远程执行 → 收到回复

- [ ] **4.5** Provider 切换
  - 对话头部下拉选择 Codex / Claude
  - 切换确认 + 状态处理
  - **验证**: 切换后下一条消息使用新 Provider

### Phase 5: 终端

- [ ] **5.1** `useControllerIO` hook
  - 监听 `controller-io-stdout`, `controller-io-stderr`, `controller-io-exit`
  - 写入 stdin
  - **验证**: 收到 event 能正确解析

- [ ] **5.2** `ConsoleTerminal.tsx` — 终端视图
  - 进程列表 / 选中进程的 stdout+stderr 输出
  - 启动/停止按钮
  - stdin 输入框
  - 等宽字体 + 代码块背景
  - **验证**: 实时输出显示

### Phase 6: 布局与响应式

- [ ] **6.1** `ConsoleLayout.tsx` — 三栏 CSS Grid
  - 左 240px / 中 280px / 右 flex
  - 栏间分隔线
  - **验证**: 宽窗口三栏并排

- [ ] **6.2** 窄窗口退化
  - `<768px` 单栏 + 返回导航
  - **验证**: 窄窗口下完整操作流程

- [ ] **6.3** 样式完善
  - 复用现有 CSS 变量
  - 新增 console-* class 命名空间
  - **验证**: 与现有面板风格一致

## Validation Commands

```bash
# TypeScript 编译
cd agent-bridge/desktop && npx tsc --noEmit

# 运行测试
cd agent-bridge/desktop && pnpm test

# 开发模式预览
cd agent-bridge/desktop && pnpm tauri dev
```

## Review Gates

- Phase 1 后：确认提取共享代码没有破坏现有 ManagedWorkspace
- Phase 4.1 后：确认 useControllerThread 的同步逻辑与 ManagedWorkspace 一致
- Phase 5 后：全链路验证（配对→对话→审批→终端）


## Debugging checkpoint — paired console synchronization (2026-12-01)

Confirmed by source and synthetic regressions, not remote-machine diagnostics:

- `ConsoleChat.publish` depended on inline parent callbacks. Publishing the first
  snapshot caused a parent render, restarted the sync effect, cleared the visible
  snapshot/draft and opened another request. Keep subscription identity separate
  from tab-label callbacks; retain tab-local state and pause inactive polling.
- `PairOutcome.device_id` is the controller's own authorized identity, not the
  remote Mac. Registry/pool/UI keys use the remote endpoint ID. Migrate legacy
  metadata while preserving its saved credential reference and pairing identity.
- The generic `stream closed` text originates from the client frame-header read.
  It did not identify Hello/Open/RPC response stage or prove a relay-auth issue.
  Add safe stage/method context without recording invitations, keys or messages.
- Environment capabilities previously loaded only once and swallowed errors;
  retry them with catalog refresh, distinguish operation errors, clear recovered
  errors and preserve stale successful data. Native setup errors must propagate.
- Native pairing can take 40s + 130s; the old 30s IPC budget could expire during
  approval. Use a matching budget, allow wait negotiation overhead and label
  mutation timeouts as unknown outcomes without automatic replay.

Focused acceptance / regression checklist:

- [x] First snapshot survives parent title/status updates with exactly one wait.
- [x] Matching thread IDs on two Macs do not share request scope or drafts.
- [x] Disconnect disables sends/approvals; reconnect resumes the durable cursor.
- [x] Initial snapshot errors are visible instead of an unexplained spinner.
- [x] Unknown sends reconcile by client message ID and are never blindly replayed.
- [x] Catalog/capability retries clear recovered errors; late listeners clean up.
- [x] Legacy registry migration preserves credential references across reloads.
- [x] Synthetic streams identify Hello/Open/response closure; DTO JSON survives
  client deserialization and Tauri serialization unchanged.
- [ ] Rebuilt app verified on both actual Macs; capture redacted stage-specific
  errors if still failing. No live pairing, remote mutations or credential access
  were used to establish the source defects above.
