# 野火 Agent 工具集（@wildfirechat/agent-toolkit）

把野火 IM 的 **Robot API**、**Server API（Admin API）** 和 **Agent 交互协议** 封装为 Agent 可直接调用的工具，同时提供 MCP Server 与 CLI 两种入口。

一套 API 核心，四个可执行入口：

| 入口 | 命令 | 传输/形态 | 工具数 |
|---|---|---|---|
| 机器人 MCP | `wf-robot-mcp` | stdio / Streamable HTTP | 70 |
| Server API MCP | `wf-server-api-mcp` | stdio / Streamable HTTP | 158 |
| 机器人 CLI | `wf-robot` | 命令行 | 70 |
| Server API CLI | `wf-server-api` | 命令行 | 158 |

> MCP 面向支持 MCP 的 Agent（Claude Desktop、DSH、OpenClaw 等）；CLI 面向 shell/终端型 Agent、脚本和运维人员。两者共用同一套 API 客户端、参数校验、错误处理和工具定义。

## 1. 三个必须先理解的设计点

### 1.1 Robot API 和 Server API 是两个独立 MCP

| | Robot API | Server API |
|---|---|---|
| 路径 | `/robot/*` | `/admin/*` |
| 默认端口 | 80 | 18080 |
| 凭证 | `robotId` + `robotSecret` | admin secret |
| 权限 | 机器人自身能力 | 用户、消息、群组、频道、会议、系统设置等全局能力 |

Server API 可以删除用户、销毁机器人、清空消息、解散群组、广播消息。**不要把两类工具放进同一个 MCP**，本项目也因此提供两个独立进程、两套端口、两套凭证。

### 1.2 这是工具，不是消息接入

本项目负责 Agent 的“手”：

- 主动发消息
- 管理群组
- 查询用户/群/消息
- 发送 Agent 交互卡片
- 调用 Server API 做运营操作

它**不负责接收消息**。用户发给机器人的普通消息，以及 Agent 卡片的 201/203 应答，仍然需要：

- IM 事件回调服务，或
- [robot-gateway](https://github.com/wildfirechat/robot-gateway)（WebSocket 反向连接），或
- 你的 Agent 服务已有的入站通道

MCP Server 不会监听 IM 回调。

### 1.3 不做旧版兼容

这是新的 `@wildfirechat/agent-toolkit` 包，不保留：

- 旧包名 `wf-robot-mcp-server`
- 旧 bin `wf-robot-mcp-server`
- 旧 `WF_MCP_PORT` 语义
- 旧版工具参数逐字兼容

迁移时按本文档重新配置即可。

## 2. 功能概览

### 2.1 机器人 MCP / CLI（70 个工具）

| 类别 | 能力 |
|---|---|
| 消息 | 发送、回复、撤回、更新、文本/图片/文件便捷发送 |
| 消息读取 | `get_message`、`get_messages` |
| 用户 | 按 ID / 手机号 / 用户名 / 邮箱查询、批量查询、搜索、好友列表、用户机器人列表 |
| 机器人 | 资料查询、资料更新、在线状态 |
| 群组 | 创建、解散、转让、修改、成员增删、管理员、禁言、发言权限、别名、extra |
| 文件 | 本机文件上传 |
| 会话 | 会话级用户设置 |
| Agent 交互 | 提问、审批、目标、任务进度、指令应答、scope=31 状态 |
| 其他 Robot API | callback、朋友圈、会议请求、预签名上传等，由 vendored SDK 自动生成 |

机器人凭证从环境变量读取，不作为每个工具的参数。

### 2.2 Server API MCP / CLI（158 个工具）

覆盖 11 个模块：

| 模块 | 能力 |
|---|---|
| `user` | 创建/更新/删除用户、封禁、在线状态、token、设备、搜索 |
| `relation` | 好友、黑名单、备注、好友申请 |
| `message` | 发消息、广播、群发、撤回、删除、清空、查询、导入 |
| `group` | 创建/解散/转让、成员、管理员、禁言、搜索、备注 |
| `chatroom` | 聊天室创建/销毁、成员、黑名单、管理员、全员禁言 |
| `channel` | 频道创建/销毁、订阅、订阅者 |
| `conference` | 会议列表、房间、录制、RTP 转发 |
| `sensitive` | 敏感词增删查 |
| `moments` | 朋友圈发帖 |
| `mesh` | 多域互联、跨域用户/好友/消息/群组 |
| `general` | 系统设置、文件、会话置顶、健康检查、上传 |

工具名格式：

```text
admin_<module>_<method_snake_case>
```

例如：

```text
admin_user_get_user_by_user_id
admin_group_create_group
admin_message_send_message
admin_message_broadcast_message
admin_user_destroy_user
admin_general_health_check
```

### 2.3 Agent 交互协议

Java Server SDK v1.5.1 已加入 Agent 预定义消息类型。本项目在机器人侧提供对应工具：

| 类型 | 方向 | 工具 |
|---|---|---|
| 200 Agent_Question | 机器人→用户 | `agent_send_question` / `agent_update_question` |
| 201 Agent_Answer | 用户→机器人 | 无（入站） |
| 202 Agent_Approval | 机器人→用户 | `agent_send_approval` / `agent_update_approval` |
| 203 Agent_ApprovalResult | 用户→机器人 | 无（入站） |
| 206 Agent_Goal | 机器人→用户 | `agent_send_goal` / `agent_update_goal` |
| 207 Agent_Command | 用户→机器人 | 无（入站，透明消息） |
| 208 Agent_Task_Progress | 机器人→用户 | `agent_send_task_progress` / `agent_update_task_progress` |
| 209 Agent_Command_Result | 机器人→用户 | `agent_send_command_result` |
| scope=31 | 会话级设置 | `agent_update_state` |

`agent_update_state` 支持：

- `runtime`（type 1）
- `metrics`（type 2）
- `panel`（type 3）
- `presence`（type 4）

卡片更新逻辑：

1. 先 `agent_send_*` 发送卡片，拿到 `messageUid` 和 `qid` / `aid` / `gid` / `flowId`。
2. 用户操作后，IM 通过回调或网关把 201/203 送入 Agent 服务。
3. Agent 调用 `agent_update_*`，工具会先 `getMessage` 读取原卡片，再 `updateMessage` 原地更新。
4. 运行状态通过 `agent_update_state` 写入 scope=31，不产生消息历史。

> 入站应答不在本项目范围内。没有回调/网关时，卡片只能发出去，无法自动收回用户选择。

## 3. 安装与构建

### 环境要求

- Node.js >= 20
- npm >= 8

### 安装

```bash
npm install
npm run build
```

可选：把 4 个命令链接到 PATH：

```bash
npm link
wf-robot --help
wf-server-api --help
```

### 配置机器人 API

```bash
export WF_IM_SERVER_URL=http://your-im-server
export WF_ROBOT_ID=your_robot_id
export WF_ROBOT_SECRET=your_robot_secret
```

### 配置 Server API

```bash
export WF_SERVER_API_URL=http://your-im-server:18080
export WF_SERVER_API_SECRET=your_admin_secret
```

> `WF_SERVER_API_SECRET` 是高权限凭证。不要作为 MCP 工具参数传递，不要写进命令行历史，不要提交仓库。

也可以使用 `.env`（Node 20+）：

```bash
node --env-file=.env dist/mcp/robot.js
node --env-file=.env dist/mcp/server-api.js
```

## 4. 配置项

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `WF_IM_SERVER_URL` | `http://localhost` | Robot API 地址 |
| `WF_ROBOT_ID` | 空 | 机器人 ID |
| `WF_ROBOT_SECRET` | 空 | 机器人密钥 |
| `WF_SERVER_API_URL` | `http://localhost:18080` | Server API 地址 |
| `WF_SERVER_API_SECRET` | 空 | admin secret |
| `WF_ROBOT_MCP_PORT` | 空 | 设置后启用 HTTP；否则 stdio |
| `WF_SERVER_API_MCP_PORT` | 空 | 设置后启用 HTTP；否则 stdio |
| `WF_MCP_HOST` | `127.0.0.1` | HTTP 监听地址；`*` 会转换为 `0.0.0.0` |
| `WF_MCP_AUTH_TOKEN` | 空 | HTTP 模式 Bearer Token |
| `WF_API_TIMEOUT_MS` | `15000` | API 超时 |
| `WF_LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `WF_ROBOT_READ_ONLY` | 空 | `1` 时只注册机器人只读工具 |
| `WF_SERVER_API_READ_ONLY` | 空 | `1` 时只注册 Server API 只读工具 |
| `WF_ROBOT_DISABLED_TOOLS` | 空 | 逗号分隔的禁用机器人工具名 |
| `WF_SERVER_API_DISABLED_TOOLS` | 空 | 逗号分隔的禁用 Server API 工具名 |
| `WF_SERVER_API_MODULES` | 空 | 逗号分隔，只注册指定模块 |

## 5. MCP 接入

### 5.1 stdio 模式（本地 Agent）

```json
{
  "mcpServers": {
    "wf-robot": {
      "command": "node",
      "args": ["/absolute/path/to/agent-toolkit/dist/mcp/robot.js"],
      "env": {
        "WF_IM_SERVER_URL": "http://your-im-server",
        "WF_ROBOT_ID": "your_robot_id",
        "WF_ROBOT_SECRET": "your_robot_secret"
      }
    },
    "wf-server-api": {
      "command": "node",
      "args": ["/absolute/path/to/agent-toolkit/dist/mcp/server-api.js"],
      "env": {
        "WF_SERVER_API_URL": "http://your-im-server:18080",
        "WF_SERVER_API_SECRET": "your_admin_secret"
      }
    }
  }
}
```

### 5.2 HTTP 模式（远程 Agent）

```bash
# 机器人 MCP，监听 127.0.0.1:3100
WF_ROBOT_MCP_PORT=3100 \
WF_IM_SERVER_URL=http://your-im-server \
WF_ROBOT_ID=... WF_ROBOT_SECRET=... \
node dist/mcp/robot.js

# Server API MCP，监听 127.0.0.1:3101
WF_SERVER_API_MCP_PORT=3101 \
WF_SERVER_API_URL=http://your-im-server:18080 \
WF_SERVER_API_SECRET=... \
node dist/mcp/server-api.js
```

健康检查：

```bash
curl http://127.0.0.1:3100/
curl http://127.0.0.1:3101/
```

带 Token 的初始化：

```bash
curl -X POST http://127.0.0.1:3101/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Authorization: Bearer <WF_MCP_AUTH_TOKEN>' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'
```

HTTP 模式特性：

- 每个 `initialize` 创建独立的 `McpServer` + `StreamableHTTPServerTransport`
- 多 Agent 会话隔离
- 空闲会话 10 分钟后自动清理
- 默认只监听 `127.0.0.1`
- `WF_MCP_AUTH_TOKEN` 同时支持：
  - `Authorization: Bearer <token>`
  - `x-api-key: <token>`
- 健康检查 `/` 不要求 Token，`/mcp` 要求 Token

## 6. CLI 使用

### 6.1 通用参数

```text
wf-robot <tool> [options]
wf-server-api <module> <method> [options]
wf-server-api <toolName> [options]
```

| 参数 | 说明 |
|---|---|
| `--json` | stdout 输出紧凑 JSON |
| `--dry-run` | 只打印工具和参数，不发请求 |
| `--yes` | 写/破坏性操作跳过确认；非交互环境必须加 |
| `--help` | 通用帮助或工具帮助 |
| `--list` | 列出工具 |
| `--server <url>` | 覆盖 Robot/Server API 地址 |
| `--secret <value>` | 覆盖 Server API secret（不建议） |
| `--robot-id` / `--robot-secret` | 覆盖机器人凭证（不建议） |
| `--timeout <ms>` | 覆盖超时 |
| `--module <name>` | Server API 列表按模块过滤 |

参数名同时支持 camelCase 和 kebab-case，例如：

```bash
--userId
--user-id
```

写/破坏性操作在交互终端会提示确认；管道或 Agent 调用环境必须显式加 `--yes`，否则退出码为 2。

### 6.2 机器人 CLI

```bash
# 连通性检查
wf-robot doctor --json

# 机器人资料
wf-robot get_robot_profile --json

# 发送文本
wf-robot send_text_message \
  --conversation-type 0 \
  --conversation-target user1 \
  --text "hello" \
  --yes

# 读取消息
wf-robot get_message --message-uid 593390215880546177 --json

# 按会话拉消息
wf-robot get_messages \
  --conversation-type 1 \
  --conversation-target group1 \
  --count 20 \
  --new-msg false \
  --json

# 发送提问卡片
wf-robot agent_send_question \
  --conversation-type 1 \
  --conversation-target group1 \
  --questions '[{"id":"q1","header":"确认","question":"是否继续？","options":[{"label":"是"},{"label":"否"}]}]' \
  --yes
```

### 6.3 Server API CLI

```bash
# 连通性检查
wf-server-api doctor --json

# 列出模块
wf-server-api list

# 列出 user 模块
wf-server-api list --module user

# 查询用户
wf-server-api user getUserByUserId --userId user1 --json

# 查询群成员
wf-server-api group getGroupMembers --groupId group1 --json

# 搜索用户
wf-server-api user searchUserByName --keyword alice --page 0 --count 20 --json

# 发消息
wf-server-api message sendMessage \
  --sender admin \
  --conversation '{"type":0,"target":"user1","line":0}' \
  --payload '{"type":1,"searchableContent":"hello"}' \
  --yes

# 直接使用完整工具名
wf-server-api admin_user_get_user_by_user_id --userId user1 --json
```


### 6.4 Agent 发现：manifest

`list --json` 返回的是原始 `ParamDef`。如果 Agent 希望直接拿到“可执行命令 + flag 映射”，使用 `manifest`：

```bash
# 机器人：全部工具，或单个工具
wf-robot manifest --json
wf-robot manifest send_text_message --json

# Server API：全部、按模块、或单个工具
wf-server-api manifest --json
wf-server-api manifest --module user --json
wf-server-api manifest user getUserByUserId --json
wf-server-api manifest admin_user_get_user_by_user_id --json
```

输出格式：

```json
{
  "version": 1,
  "command": "wf-robot",
  "toolCount": 1,
  "tools": [
    {
      "name": "send_text_message",
      "danger": "write",
      "description": "发送文本消息（自动构造文本 payload）",
      "usage": "wf-robot send_text_message --conversation-type <number> --conversation-target <string> --text <string> [options]",
      "flags": [
        {
          "flag": "--conversation-type",
          "param": "conversationType",
          "required": true,
          "type": "number",
          "min": 0,
          "max": 4,
          "description": "会话类型",
          "takesValue": true,
          "repeatable": false
        }
      ]
    }
  ]
}
```

每个 flag 包含：

| 字段 | 说明 |
|---|---|
| `flag` | CLI 参数名，直接使用 |
| `param` | 对应 ParamDef / MCP 参数名 |
| `required` | 是否必填 |
| `type` / `itemType` | 参数类型 |
| `enum` / `min` / `max` | 取值约束 |
| `takesValue` | `false` 表示布尔开关，不需要值 |
| `repeatable` | 数组参数可重复传，或传 JSON 数组 |
| `fields` / `itemFields` | 对象/对象数组的结构 |
| `description` | 参数说明 |

Server API 的 manifest 还会包含 `module` 和 `method`，并生成：

```text
wf-server-api user getUserByUserId --user-id <string>
```

推荐 Agent 调用流程：

```bash
# 1. 发现
wf-robot manifest --json

# 2. 选择工具，读取 usage / flags

# 3. 先试运行
wf-robot send_text_message \
  --conversation-type 0 \
  --conversation-target user1 \
  --text hello \
  --dry-run --json

# 4. 正式执行
wf-robot send_text_message \
  --conversation-type 0 \
  --conversation-target user1 \
  --text hello \
  --json
```

说明：

- `manifest` 不需要凭证，可离线查看
- 会应用 `WF_*_READ_ONLY` / `WF_*_DISABLED_TOOLS` / `WF_SERVER_API_MODULES` 过滤
- `usage` 只展开必填参数；可选参数在 `flags` 中完整列出
- `--json` 输出紧凑 JSON；不加 `--json` 输出格式化 JSON

## 7. 安全与权限

### 7.1 Server API 默认全量开放

按当前项目选择，Server API 工具**默认全部注册、全部可调用**，包括：

- 删除用户
- 销毁机器人
- 删除/撤回/清空消息
- 解散群组、踢人、转让群主
- 广播/群发
- 修改系统设置

如果部署环境不是完全可信，至少启用一种收窄策略：

```bash
# 只注册只读工具
WF_SERVER_API_READ_ONLY=1

# 只注册部分模块
WF_SERVER_API_MODULES=user,group,message

# 禁用具体工具
WF_SERVER_API_DISABLED_TOOLS=admin_user_destroy_user,admin_user_get_user_token,admin_message_broadcast_message
```

### 7.2 凭证

- Robot 凭证默认从 `WF_ROBOT_ID` / `WF_ROBOT_SECRET` 读取
- Server API secret 默认从 `WF_SERVER_API_SECRET` 读取
- MCP 工具参数中不包含凭证
- CLI 支持 `--robot-id` / `--robot-secret` / `--secret` 覆盖，但会进入命令历史，只建议临时调试使用
- 默认 info 日志只记录工具名、危险级别和参数键名；debug 级别可能输出请求体等调试信息

### 7.3 网络

- MCP HTTP 默认 `127.0.0.1`
- 对外提供服务时显式设置 `WF_MCP_HOST=0.0.0.0`
- 必须放在 HTTPS / 反向代理之后
- 建议启用 `WF_MCP_AUTH_TOKEN`
- Server API 的 18080 端口只应在可信内网可达

### 7.4 工具返回

本项目**不对工具返回内容做脱敏**。部分接口会返回机器人 `secret` 等敏感字段，例如：

- `get_robot_profile`
- `admin_user_get_robot_info`
- `admin_user_get_all_robots`

不要把工具输出直接转发给不可信模型或用户；如需要，在 Agent 侧自行过滤。

### 7.5 没有任意透传接口

Server API MCP 不提供 `raw_request` / 任意 `/admin/*` 透传，所有调用都映射到固定的 SDK 方法。这样工具集合是固定、可审计的。

## 8. 项目结构

```text
src/
├── core/
│   ├── config.ts          # 环境变量、URL、策略开关
│   ├── signing.ts         # Server API nonce/timestamp/sign
│   ├── admin-http.ts      # 直接调用 /admin/*（补齐 JS SDK 缺失接口）
│   ├── result.ts          # IMResult 解包、错误码、64 位 ID、JSON 序列化
│   ├── message.ts         # 消息 payload、Agent 200-209 卡片构造
│   ├── tool.ts            # ToolDefinition、Zod schema、注解、策略过滤
│   ├── mcp-server.ts      # stdio / Streamable HTTP、会话、鉴权
│   └── logger.ts          # stderr 日志
├── robot/
│   ├── tools.ts           # 机器人 curated 工具 + Agent 卡片工具
│   ├── catalog.generated.ts
│   └── media.ts           # 图片下载、缩略图、临时文件
├── server-api/
│   ├── tools.ts           # Server API 工具注册与调用
│   ├── catalog.generated.ts
│   └── extra.ts           # JS SDK 缺失的 search 接口
├── mcp/
│   ├── robot.ts
│   └── server-api.ts
├── cli/
│   ├── robot.ts
│   ├── server-api.ts
│   └── common.ts
└── vendor/
    └── wildfire-sdk/      # vendored Wildfire JS Server SDK 1.0.3
```

### 关键实现

- **统一错误处理**：`IMResult.code !== 0` 在 MCP 中变成 `isError: true`，CLI 非零退出。
- **64 位 long 精确传输**：工具入参/出参中的 `messageUid` / `messageId` 用字符串；发送给 IM 时由 `stringifyWithLongs` 还原为精确 JSON 数字字面量。野火服务端 Java `long` 字段不接受 JSON 字符串。
- **工具定义复用**：MCP 的 Zod schema、CLI 参数解析、handler 共用同一份 `ParamDef`。
- **默认本地监听**：HTTP MCP 默认不对外暴露。
- **固定目录**：没有任意 admin 透传。
- **危险级别**：`read` / `write` / `destructive`，MCP 映射为 `readOnlyHint` / `destructiveHint`。

### vendored SDK 补丁

`src/vendor/wildfire-sdk` 是本项目内置的 Wildfire JS SDK，额外打了两类兼容补丁：

1. **long JSON 序列化**：`utils/longJson.js`，避免 `messageUid` 按字符串发送导致服务端 `Invalid parameter`。
2. **member_extra**：创建群/加成员时把 `null` 序列化为 `""`，避免本地服务端拒绝。

升级 vendored SDK 时需要重新应用，详见 [NOTICE](./NOTICE)。

## 9. 开发与测试

```bash
# 重新生成工具目录（读取 src/vendor/wildfire-sdk）
npm run generate

# 构建
npm run build

# 单元 + 集成测试（使用本地 mock IM，不依赖真实服务器）
npm test
```

当前测试结果：**32 个测试全部通过**。

覆盖范围：

- Server API 签名、请求体、错误码、64 位 long 字面量
- Agent 卡片类型、persistFlag、content、digest
- 机器人消息发送、问题卡、审批卡原地更新、scope=31 状态
- Server API 生成工具、扩展 search、health check
- 两个 MCP Server 的 stdio 初始化与 `tools/list`
- 两个 CLI 的帮助、列表、dry-run、真实 mock HTTP 调用

真实本地 IM 联调已验证：

- Robot API：资料、用户、消息收发/读取/撤回、图片、文件、群创建/成员/改名/解散
- Agent 卡片：200/202/206/208/209 与 scope=31 状态
- Server API：用户/机器人/群组/消息查询、消息发送/删除
- 高风险操作：删除临时用户、销毁临时机器人、删除消息、广播与删除广播、清空消息接口
- HTTP MCP 鉴权：
  - 无 Token / 错误 Token → `401`
  - Bearer Token / `x-api-key` → 初始化成功
  - 带 Token 的 `tools/list` 正常返回 158 个工具

> 清空消息与广播删除在 Admin API 返回成功后，Admin 侧没有直接读取用户时间线/广播删除状态的接口，因此这两项只验证到 API 调用成功，未做客户端侧数据验证。高风险测试使用的临时用户/机器人已清理。

## 10. 限制

- **不接收消息**：普通用户消息、201/203 应答需要回调或 robot-gateway。
- **本地文件路径**：`send_image_message` / `send_file_message` / `upload_file` 的 `filePath` 是 MCP 服务端本机路径；远程部署请使用 URL。
- **Server API 高风险**：默认全量开放，生产环境必须按需收窄。
- **MCP 没有自动确认**：MCP 工具调用不会弹确认；确认由 Agent/客户端负责。CLI 有 `--yes` 确认机制。
- **工具返回不脱敏**：敏感字段按接口原样返回，调用方自行处理。
- **Node >= 20**：依赖内置 fetch、AbortSignal.timeout、readline/promises。

## 11. 许可证

项目使用 MIT License，见 [LICENSE](./LICENSE)。

vendored Wildfire JS SDK 来源与补丁说明见 [NOTICE](./NOTICE)。
