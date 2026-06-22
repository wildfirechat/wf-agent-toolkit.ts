#!/usr/bin/env node
/**
 * MCP HTTP 接口测试脚本
 *
 * 用法：
 *   node scripts/test-http.mjs [--port 3100] [--all] [--send] [--group] [--destructive]
 *
 * 环境变量：
 *   WF_TEST_ROBOT_ID            机器人ID
 *   WF_TEST_ROBOT_SECRET        机器人密钥
 *   WF_TEST_TARGET_USER         已存在的用户ID（用于用户/消息测试）
 *   WF_TEST_TARGET_GROUP        已存在的群组ID（用于群组测试）
 *   WF_TEST_TARGET_MESSAGE_UID  已存在的消息UID（用于 reply/recall/update）
 *   WF_TEST_IMAGE_URL           测试用网络图片URL（send_image_message 等）
 *   WF_TEST_FILE_URL            测试用网络文件URL（send_file_message 等）
 *   WF_TEST_FILE_NAME           网络文件名称
 *
 * 说明：
 * - 默认只验证协议和 34 个工具是否已注册，不需要凭证。
 * - 设置 WF_TEST_ROBOT_ID / WF_TEST_ROBOT_SECRET 后，会测试只读工具。
 * - 写操作默认不执行，需显式通过 --send / --group / --destructive 开启。
 * - --all 等价于 --send --group --destructive。
 */

import http from "http";
import fs from "fs";
import path from "path";
import os from "os";

const args = process.argv.slice(2);
const PORT = parseInt(getArg(args, "--port") || "3100", 10);
const RUN_SEND = hasFlag(args, "--send") || hasFlag(args, "--all");
const RUN_GROUP = hasFlag(args, "--group") || hasFlag(args, "--all");
const RUN_DESTRUCTIVE = hasFlag(args, "--destructive") || hasFlag(args, "--all");
const BASE_URL = `http://localhost:${PORT}`;

const ROBOT_ID = process.env.WF_TEST_ROBOT_ID || "";
const ROBOT_SECRET = process.env.WF_TEST_ROBOT_SECRET || "";
const TARGET_USER = process.env.WF_TEST_TARGET_USER || "";
const TARGET_GROUP = process.env.WF_TEST_TARGET_GROUP || "";
const TARGET_MESSAGE_UID = process.env.WF_TEST_TARGET_MESSAGE_UID
  ? Number(process.env.WF_TEST_TARGET_MESSAGE_UID)
  : 0;
const IMAGE_URL = process.env.WF_TEST_IMAGE_URL || "";
const FILE_URL = process.env.WF_TEST_FILE_URL || "";
const FILE_NAME = process.env.WF_TEST_FILE_NAME || "test.txt";

const EXPECTED_TOOLS = [
  "send_message",
  "send_message_with_options",
  "reply_message",
  "recall_message",
  "update_message",
  "send_text_message",
  "send_image_message",
  "send_file_message",
  "send_text_message_with_options",
  "send_image_message_with_options",
  "send_file_message_with_options",
  "get_user_info",
  "get_user_info_by_mobile",
  "get_user_info_by_name",
  "get_owner_friend_list",
  "search_user_by_display_name",
  "get_user_robots",
  "get_robot_profile",
  "create_group",
  "get_group_info",
  "dismiss_group",
  "transfer_group",
  "modify_group_info",
  "get_group_members",
  "get_group_member",
  "add_group_members",
  "set_group_manager",
  "mute_group_member",
  "allow_group_member",
  "kickoff_group_members",
  "quit_group",
  "set_group_member_alias",
  "set_group_member_extra",
  "upload_file",
];

let requestId = 0;
let sessionId = "";

function getArg(argv, key) {
  const idx = argv.indexOf(key);
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : undefined;
}

function hasFlag(argv, key) {
  return argv.includes(key);
}

function parseSse(data) {
  const lines = data.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("data:")) {
      return JSON.parse(line.slice(5).trimStart());
    }
  }
  throw new Error("SSE 响应中没有 data 行");
}

function parseResponse(data, contentType = "") {
  if (!data) return {};
  if (contentType.includes("text/event-stream")) {
    return parseSse(data);
  }
  try {
    return JSON.parse(data);
  } catch {
    // 某些实现即使 content-type 不是 event-stream 也返回 SSE 格式，兜底解析
    try {
      return parseSse(data);
    } catch {
      return data;
    }
  }
}

function rpc(method, params = {}, sid = "") {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const req = http.request(
      `${BASE_URL}/mcp`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "Mcp-Session-Id": sid,
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (res) => {
        const newSid = res.headers["mcp-session-id"] || sid;
        const contentType = res.headers["content-type"] || "";
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          const parsed = parseResponse(data, contentType);
          resolve({ statusCode: res.statusCode, sessionId: newSid, body: parsed });
        });
      }
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function healthCheck() {
  return new Promise((resolve, reject) => {
    http
      .get(`${BASE_URL}/`, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ statusCode: res.statusCode, body: data }));
      })
      .on("error", reject);
  });
}

async function assertToolCall(name, args, expectError = false) {
  const result = await rpc(
    "tools/call",
    { name, arguments: { robotId: ROBOT_ID, robotSecret: ROBOT_SECRET, ...args } },
    sessionId
  );

  if (result.body.error) {
    if (expectError) {
      console.log(`  [SKIP/EXPECTED] ${name}: ${result.body.error.message}`);
      return { ok: true, skipped: true, result: result.body };
    }
    console.log(`  [FAIL] ${name}: ${JSON.stringify(result.body.error)}`);
    return { ok: false, result: result.body };
  }

  const toolResult = result.body.result;
  const text = toolResult?.content?.[0]?.text || "";
  const isToolError = toolResult?.isError || text.startsWith("错误:");

  if (isToolError) {
    if (expectError) {
      console.log(`  [SKIP/EXPECTED] ${name}: ${text}`);
      return { ok: true, skipped: true, result: toolResult };
    }
    console.log(`  [FAIL] ${name}: ${text}`);
    return { ok: false, result: toolResult };
  }

  console.log(`  [PASS] ${name}`);
  return { ok: true, result: toolResult };
}

function skip(name, reason) {
  console.log(`  [SKIP] ${name}: ${reason}`);
  return { ok: true, skipped: true };
}

function extractResult(text) {
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === "string" || typeof parsed === "number") return String(parsed);
    return parsed.result ?? parsed.groupId ?? parsed.group_id ?? text;
  } catch {
    return text;
  }
}

async function main() {
  console.log(`\n=== 野火机器人 MCP HTTP 接口测试 ===`);
  console.log(`服务端: ${BASE_URL}`);
  console.log(`测试范围: 默认=协议+工具列表 | --send=${RUN_SEND} | --group=${RUN_GROUP} | --destructive=${RUN_DESTRUCTIVE}`);

  // 1. 健康检查
  console.log(`\n[1/4] 健康检查 ${BASE_URL}/`);
  const health = await healthCheck();
  if (health.statusCode !== 200) {
    console.error(`健康检查失败: HTTP ${health.statusCode} - ${health.body}`);
    process.exit(1);
  }
  console.log(`  [PASS] 健康检查: ${health.body}`);

  // 2. 初始化会话
  console.log(`\n[2/4] 初始化 MCP 会话`);
  const init = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "wf-robot-mcp-test", version: "1.0.0" },
  });
  if (init.body.error || init.statusCode >= 400) {
    console.error(`初始化失败: HTTP ${init.statusCode} - ${JSON.stringify(init.body)}`);
    process.exit(1);
  }
  sessionId = init.sessionId;
  if (!sessionId) {
    console.error(`初始化未返回 Mcp-Session-Id`);
    process.exit(1);
  }
  console.log(`  [PASS] 初始化成功, sessionId=${sessionId}`);

  // 3. 已初始化通知 + 列出工具
  console.log(`\n[3/4] 列出工具并校验`);
  await rpc("notifications/initialized", {}, sessionId);
  const list = await rpc("tools/list", {}, sessionId);
  if (list.body.error) {
    console.error(`列出工具失败: ${JSON.stringify(list.body.error)}`);
    process.exit(1);
  }
  const tools = list.body.result?.tools || [];
  const names = new Set(tools.map((t) => t.name));
  const missing = EXPECTED_TOOLS.filter((n) => !names.has(n));
  if (missing.length > 0) {
    console.error(`  [FAIL] 缺少工具: ${missing.join(", ")}`);
    process.exit(1);
  }
  const extra = tools.map((t) => t.name).filter((n) => !EXPECTED_TOOLS.includes(n));
  console.log(`  [PASS] 已注册 ${tools.length} 个工具`);
  if (extra.length > 0) {
    console.log(`  [INFO] 额外工具: ${extra.join(", ")}`);
  }

  // 4. 工具调用测试
  console.log(`\n[4/4] 工具调用测试`);
  if (!ROBOT_ID || !ROBOT_SECRET) {
    console.log(`未设置 WF_TEST_ROBOT_ID / WF_TEST_ROBOT_SECRET，跳过工具调用测试。`);
    console.log(`如需测试工具调用，请先设置凭证再运行。\n`);
    return;
  }

  const results = [];

  // ---------- 只读工具 ----------
  console.log(`\n  --- 只读工具 ---`);
  results.push(await assertToolCall("get_robot_profile", {}));
  if (TARGET_USER) {
    results.push(await assertToolCall("get_user_info", { userId: TARGET_USER }));
    results.push(await assertToolCall("get_user_robots", { userId: TARGET_USER }));
  } else {
    results.push(skip("get_user_info", "未设置 WF_TEST_TARGET_USER"));
    results.push(skip("get_user_robots", "未设置 WF_TEST_TARGET_USER"));
  }
  results.push(await assertToolCall("get_owner_friend_list", {}));
  // 手机号/用户名/昵称搜索依赖实际数据，传入空值预期服务端返回错误或空结果，不算测试失败
  results.push(await assertToolCall("get_user_info_by_mobile", { mobile: "13800000000" }, true));
  results.push(await assertToolCall("get_user_info_by_name", { userName: "testuser" }, true));
  results.push(await assertToolCall("search_user_by_display_name", { keyword: "test" }, true));

  if (TARGET_GROUP) {
    results.push(await assertToolCall("get_group_info", { groupId: TARGET_GROUP }));
    results.push(await assertToolCall("get_group_members", { groupId: TARGET_GROUP }));
    if (TARGET_USER) {
      results.push(await assertToolCall("get_group_member", { groupId: TARGET_GROUP, memberId: TARGET_USER }));
    }
  } else {
    results.push(skip("get_group_info", "未设置 WF_TEST_TARGET_GROUP"));
    results.push(skip("get_group_members", "未设置 WF_TEST_TARGET_GROUP"));
    results.push(skip("get_group_member", "未设置 WF_TEST_TARGET_GROUP"));
  }

  // ---------- 消息工具 ----------
  console.log(`\n  --- 消息工具 ---`);
  if (RUN_SEND) {
    if (TARGET_USER) {
      const payload = JSON.stringify({ type: 1, searchableContent: "MCP 测试消息" });
      results.push(await assertToolCall("send_message", {
        sender: ROBOT_ID,
        conversation_type: 0,
        conversation_target: TARGET_USER,
        conversation_line: 0,
        payload,
      }));
      results.push(await assertToolCall("send_message_with_options", {
        sender: ROBOT_ID,
        conversation_type: 0,
        conversation_target: TARGET_USER,
        conversation_line: 0,
        payload,
      }));
      results.push(await assertToolCall("send_text_message", {
        sender: ROBOT_ID,
        conversation_type: 0,
        conversation_target: TARGET_USER,
        text: "MCP 文本测试",
      }));
      results.push(await assertToolCall("send_text_message_with_options", {
        sender: ROBOT_ID,
        conversation_type: 0,
        conversation_target: TARGET_USER,
        text: "MCP 文本测试 with options",
      }));

      if (IMAGE_URL) {
        results.push(await assertToolCall("send_image_message", {
          sender: ROBOT_ID,
          conversation_type: 0,
          conversation_target: TARGET_USER,
          imageUrl: IMAGE_URL,
        }));
        results.push(await assertToolCall("send_image_message_with_options", {
          sender: ROBOT_ID,
          conversation_type: 0,
          conversation_target: TARGET_USER,
          imageUrl: IMAGE_URL,
        }));
      } else {
        results.push(skip("send_image_message", "未设置 WF_TEST_IMAGE_URL"));
        results.push(skip("send_image_message_with_options", "未设置 WF_TEST_IMAGE_URL"));
      }

      if (FILE_URL) {
        results.push(await assertToolCall("send_file_message", {
          sender: ROBOT_ID,
          conversation_type: 0,
          conversation_target: TARGET_USER,
          fileUrl: FILE_URL,
          fileName: FILE_NAME,
        }));
        results.push(await assertToolCall("send_file_message_with_options", {
          sender: ROBOT_ID,
          conversation_type: 0,
          conversation_target: TARGET_USER,
          fileUrl: FILE_URL,
          fileName: FILE_NAME,
        }));
      } else {
        results.push(skip("send_file_message", "未设置 WF_TEST_FILE_URL"));
        results.push(skip("send_file_message_with_options", "未设置 WF_TEST_FILE_URL"));
      }

      if (TARGET_MESSAGE_UID) {
        const replyPayload = JSON.stringify({ type: 1, searchableContent: "MCP 回复测试" });
        results.push(await assertToolCall("reply_message", { messageUid: TARGET_MESSAGE_UID, only2Sender: false, payload: replyPayload }));
        results.push(await assertToolCall("update_message", { messageUid: TARGET_MESSAGE_UID, payload: replyPayload }));
        results.push(await assertToolCall("recall_message", { messageUid: TARGET_MESSAGE_UID }));
      } else {
        results.push(skip("reply_message", "未设置 WF_TEST_TARGET_MESSAGE_UID"));
        results.push(skip("update_message", "未设置 WF_TEST_TARGET_MESSAGE_UID"));
        results.push(skip("recall_message", "未设置 WF_TEST_TARGET_MESSAGE_UID"));
      }
    } else {
      console.log(`  未设置 WF_TEST_TARGET_USER，跳过消息工具测试`);
    }
  } else {
    console.log(`  未使用 --send，跳过消息工具测试`);
  }

  // ---------- 群组工具 ----------
  console.log(`\n  --- 群组工具 ---`);
  let createdGroupId = "";
  if (RUN_GROUP) {
    if (TARGET_USER) {
      // 创建测试群组，所有写操作只在这个测试群组上执行
      const groupName = `mcp-test-${Date.now()}`;
      const createRes = await assertToolCall("create_group", {
        groupInfo: JSON.stringify({ name: groupName, portrait: "", type: 0, extra: "" }),
        members: JSON.stringify([{ member_id: TARGET_USER, type: 0, alias: "" }]),
      });
      results.push(createRes);
      if (createRes.ok && !createRes.skipped && createRes.result?.content?.[0]?.text) {
        createdGroupId = extractResult(createRes.result.content[0].text);
      }

      if (createdGroupId) {
        console.log(`  测试群组ID: ${createdGroupId}`);
        results.push(await assertToolCall("get_group_info", { groupId: createdGroupId }));
        results.push(await assertToolCall("modify_group_info", { groupId: createdGroupId, type: 0, value: `${groupName}-updated` }));
        results.push(await assertToolCall("set_group_member_alias", { groupId: createdGroupId, memberId: TARGET_USER, alias: "test-alias" }));
        results.push(await assertToolCall("set_group_member_extra", { groupId: createdGroupId, memberId: TARGET_USER, extra: "test-extra" }));

        if (RUN_DESTRUCTIVE) {
          results.push(await assertToolCall("set_group_manager", { groupId: createdGroupId, memberIds: JSON.stringify([TARGET_USER]), isManager: true }));
          results.push(await assertToolCall("mute_group_member", { groupId: createdGroupId, memberIds: JSON.stringify([TARGET_USER]), isMute: true }));
          results.push(await assertToolCall("allow_group_member", { groupId: createdGroupId, memberIds: JSON.stringify([TARGET_USER]), isAllow: true }));
          results.push(await assertToolCall("kickoff_group_members", { groupId: createdGroupId, memberIds: JSON.stringify([TARGET_USER]) }));
          results.push(await assertToolCall("add_group_members", {
            groupId: createdGroupId,
            members: JSON.stringify([{ member_id: TARGET_USER, type: 0, alias: "" }]),
          }));
          results.push(await assertToolCall("transfer_group", { groupId: createdGroupId, newOwner: TARGET_USER }));
          results.push(await assertToolCall("quit_group", { groupId: createdGroupId }));
          results.push(await assertToolCall("dismiss_group", { groupId: createdGroupId }));
        } else {
          console.log(`  未使用 --destructive，跳过高风险群组操作`);
        }
      } else {
        console.log(`  create_group 未返回可用 groupId，跳过群组写操作测试`);
      }
    } else {
      console.log(`  未设置 WF_TEST_TARGET_USER，跳过群组工具测试`);
    }
  } else {
    console.log(`  未使用 --group，跳过群组工具测试`);
  }

  // ---------- 文件上传 ----------
  console.log(`\n  --- 文件上传 ---`);
  const tmpFile = path.join(os.tmpdir(), `mcp_test_${Date.now()}.txt`);
  fs.writeFileSync(tmpFile, "MCP 测试文件内容");
  try {
    results.push(await assertToolCall("upload_file", { filePath: tmpFile, mediaType: 4 }));
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }

  // ---------- 汇总 ----------
  const passed = results.filter((r) => r.ok && !r.skipped).length;
  const failed = results.filter((r) => !r.ok).length;
  const skipped = results.filter((r) => r.skipped).length;
  console.log(`\n=== 测试结果 ===`);
  console.log(`  通过: ${passed}`);
  console.log(`  失败: ${failed}`);
  console.log(`  跳过: ${skipped}`);
  console.log(`  总计: ${results.length}`);

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
