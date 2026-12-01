# Desktop console UI — Technical Design

## Component Architecture

```
App.tsx
├── 现有面板（tab: devices / agents / settings / ...）
└── ConsoleView.tsx (tab: console)
    ├── ConsoleLayout.tsx — 三栏 CSS Grid 容器
    │   ├── DevicePanel.tsx — 左栏
    │   │   ├── DeviceList — 设备列表 + 连接状态
    │   │   ├── PairSheet — 配对面板（粘贴邀请）
    │   │   └── ProjectList — 选中设备的项目列表
    │   ├── ThreadPanel.tsx — 中栏
    │   │   ├── ThreadList — 对话列表
    │   │   └── NewThreadForm — 新建对话
    │   └── DetailPanel.tsx — 右栏
    │       ├── ConsoleChat.tsx — 对话聊天（主视图）
    │       │   ├── MessageList — 消息流
    │       │   ├── ApprovalCard — 审批内嵌卡片
    │       │   └── ChatComposer — 输入框 + 发送
    │       ├── ConsoleTerminal.tsx — 终端输出
    │       └── ConsoleEmpty.tsx — 空状态提示
    └── hooks/
        ├── useControllerDevices.ts — 设备列表 + 状态订阅
        ├── useControllerProjects.ts — 远程项目列表
        ├── useControllerThread.ts — 对话同步（snapshot + wait loop）
        └── useControllerIO.ts — 终端 IO 事件订阅
```

## State Management

### Bridge API 扩展（controllerBridge）

在 `bridge.ts` 旁新建 `controllerBridge.ts`，封装 controller_* Tauri commands：

```typescript
export const controllerBridge = {
  listDevices: () => call<ControllerDevice[]>("controller_list_devices"),
  pair: (invitation: string) => call<ControllerDevice>("controller_pair", { invitation }),
  removeDevice: (deviceId: string) => call<void>("controller_remove_device", { deviceId }),
  // ... all controller_* commands
};
export type ControllerBridge = typeof controllerBridge;
```

### Hooks

**useControllerDevices**:
```typescript
// 加载设备列表 + 监听 controller-device-state event 实时更新
const { devices, pairing, pair, removeDevice } = useControllerDevices(api);
```

**useControllerThread**（核心——复用 managedState.ts 逻辑）:
```typescript
// 与 ManagedWorkspace 中相同的 snapshot → wait → applyReplay 循环
// 但调用 controller_* 而非 managed_call
const { snapshot, connected, send, interrupt, approve } = useControllerThread(api, deviceId, threadId);
```

## Layout

```
┌────────────────────────────────────────────────────────┐
│ Header: ArcLink · 控制台                       [设置]  │
│ [设备] [Agent] [控制台]                               │
├──────────┬────────────┬────────────────────────────────┤
│ 左栏 240px│ 中栏 280px │ 右栏 flex                      │
│          │            │                                │
│ ■ Mac-A  │ 对话-1  ⬤  │  [Codex · 进行中]              │
│   在线·直连│ 对话-2     │  ┌─────────────────────────┐  │
│ □ Mac-B  │ 对话-3     │  │ user: 请帮我...          │  │
│   离线    │            │  │ assistant: 好的，我来... │  │
│          │ [+ 新对话]  │  │ ┌── 审批 ──────────┐    │  │
│ 项目列表  │            │  │ │ $ rm -rf /tmp/x  │    │  │
│ my-app   │            │  │ │ [拒绝] [批准]     │    │  │
│ web-proj │            │  │ └──────────────────┘    │  │
│          │            │  └─────────────────────────┘  │
│ [+ 配对]  │            │  [输入消息...        ] [发送]  │
└──────────┴────────────┴────────────────────────────────┘
```

CSS Grid:
```css
.console-layout {
  display: grid;
  grid-template-columns: 240px 280px 1fr;
  height: 100%;
}
@media (max-width: 768px) {
  .console-layout { grid-template-columns: 1fr; }
  /* 显示当前活跃栏 + 返回按钮 */
}
```

## Data Flow

```
用户发送消息
  ↓
ChatComposer.send()
  ↓
controllerBridge.threadSend(deviceId, threadId, text, revision)
  ↓ Tauri IPC
controller_thread_send → BridgeConnection.send_managed_thread()
  ↓ iroh RPC
远程 agentd 执行
  ↓
useControllerThread: wait loop 收到新 events
  ↓
applyThreadReplay(snapshot, replay)  ← 复用 managedState.ts
  ↓
React 重渲染消息列表
```

## Reuse from ManagedWorkspace

以下逻辑从现有 `ManagedWorkspace.tsx` / `managedState.ts` 提取为共享：

| 现有代码 | 提取为 | 用途 |
|---------|-------|------|
| `applyThreadReplay()` | `managedState.ts`（已有）| event 合并 |
| `UnsupportedThreadSchemaError` | `managedState.ts`（已有）| schema 版本检查 |
| 状态文字映射 `statusText()` | `shared/labels.ts` | 对话/进程状态中文 |
| `providerLabel()` | `shared/labels.ts` | Provider 显示名 |
| localStorage 缓存逻辑 | `shared/cache.ts` | snapshot 本地缓存 |
| uncertain/pendingSwitch 状态机 | `useControllerThread.ts` | 异常状态处理 |

## Types（controllerTypes.ts）

```typescript
export interface ControllerDevice {
  device_id: string;
  endpoint_id: string;
  name: string;
  relay_url: string | null;
  paired_at: string;
  last_seen: string | null;
  state: "connected" | "connecting" | "disconnected" | "failed";
  path_kind: "direct" | "relay" | "unknown" | null;
}

export interface ControllerDeviceEvent {
  device_id: string;
  state: string;
  path_kind?: string;
  detail?: string;
}
```

Managed 类型复用现有 `types.ts` 中的 `ManagedProject`, `ManagedThread`, `ThreadSnapshot` 等。
