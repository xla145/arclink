# Desktop console master client

## Goal

将 ArcLink 桌面端从"只是本机 agentd 管理面板"升级为**主控客户端**——可以连接并控制其他 Mac 上的 Agent，完整复刻 iOS 客户端的远程控制体验。

技术路线：Rust（Tauri 后端，直接调用 `agent-bridge-client` crate）+ React（前端 UI）。

## Scope

### In-scope

1. **远程设备管理** — 粘贴邀请配对远程 Mac、管理多台已配对设备、连接状态实时显示
2. **远程项目浏览** — 发现远程 Mac 上的 Codex / Claude 项目，注册为 managed project
3. **Managed Thread 对话** — 创建 / 发送 / 接收消息 / 实时流式同步，含 provider/model 切换
4. **远程审批** — 命令执行和文件写入的审批请求处理（允许/拒绝）
5. **远程终端** — 启动 Agent 进程、查看 stdout/stderr 实时输出、停止进程
6. **并行保留 agentd 本机功能** — 现有被控端面板不受影响

### Out-of-scope（首期）

- 图片附件发送（iOS ChatView 有，桌面端后续补齐）
- 自动发现同网段 Mac（首期通过邀请 JSON 手动配对）
- 多窗口打开不同设备的对话
- Mac App Store 分发

## Architecture Overview

```
┌───────────────────────────────────────────────────────┐
│  Tauri App (Rust)                                     │
│  ┌────────────┐  ┌──────────────────────────────────┐ │
│  │  agentd     │  │  controller (new)                │ │
│  │  (被控端)   │  │  ├─ DeviceRegistry               │ │
│  │  已有功能   │  │  ├─ BridgeConnection per device  │ │
│  │            │  │  └─ controller_* Tauri commands   │ │
│  └────────────┘  └──────────────────────────────────┘ │
│          ↑ managed_call           ↑ controller_* cmds │
├──────────┼────────────────────────┼───────────────────┤
│  React Frontend                                       │
│  ┌────────────────┐  ┌──────────────────────────────┐ │
│  │  现有面板      │  │  Console (new)                │ │
│  │  设备/Agent    │  │  三栏布局                     │ │
│  │  管理/设置     │  │  设备→项目→对话/审批/终端     │ │
│  └────────────────┘  └──────────────────────────────┘ │
└───────────────────────────────────────────────────────┘
            iroh P2P + relay  ↕
     ┌──────────┐    ┌──────────┐
     │  Mac A   │    │  Mac B   │
     │  agentd  │    │  agentd  │
     └──────────┘    └──────────┘
```

## Task Map

| Child Task | 职责 | 依赖 |
|-----------|------|------|
| **desktop-console-rust** | Tauri 后端控制层：agent-bridge-client 集成、设备注册表、连接管理、Tauri commands | 无 |
| **desktop-console-ui** | React 前端：Console 三栏布局、设备列表、项目浏览、对话、审批、终端 | desktop-console-rust |
| **desktop-console-parity** | 补齐 iOS 功能差距：历史导入、目录选择器、git 分支、catalog 缓存、通知 | desktop-console-ui |

## Cross-child Acceptance Criteria

- [ ] 桌面端可通过粘贴邀请 JSON 配对一台远程 Mac
- [ ] 配对后自动连接，实时显示连接状态（在线/离线/中继/直连）
- [ ] 能浏览远程 Mac 上的 Codex / Claude 项目
- [ ] 能创建 managed thread、发送消息并实时接收 Agent 回复
- [ ] 能在桌面端处理远程审批请求（允许/拒绝）
- [ ] 能启动/停止远程 Agent 进程并查看终端输出
- [ ] 现有的 agentd 被控端功能（设备管理、QR 配对、共享对话）不受影响
- [ ] 多台已配对设备可在侧边栏切换
- [ ] 断线自动重连

## Constraints

- `agent-bridge-client` 现有 API 带 `uniffi` 属性但核心是纯 Rust，Tauri 侧可直接 crate 调用
- 凭证（relay access key）使用 macOS Keychain 存储（`security-framework` crate 已在依赖中）
- iroh endpoint 在 agentd server 和 controller client 间共享以节省端口
- 前端复用现有设计系统（CSS 变量、组件风格），不引入新 UI 框架
