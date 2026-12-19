import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRobotTools, createRobotServiceForConfig } from "../dist/robot/tools.js";
import { Logger } from "../dist/core/logger.js";
import { startMockServer } from "./helpers.mjs";

const logger = new Logger("test", "error", () => {});

function findTool(tools, name) {
  const tool = tools.find((item) => item.name === name);
  assert.ok(tool, `missing tool ${name}`);
  return tool;
}

function sign(secret, req) {
  return createHash("sha1").update(`${req.headers.nonce}|${secret}|${req.headers.timestamp}`).digest("hex");
}

async function makeContext() {
  const mock = await startMockServer((req) => {
    if (req.path === "/robot/profile") {
      return { body: { code: 0, msg: "success", result: { userId: "robot1", displayName: "Robot" } } };
    }
    if (req.path === "/robot/message/send") {
      return { body: { code: 0, msg: "success", result: { messageUid: 1234567890, timestamp: 1700000000000 } } };
    }
    if (req.path === "/robot/message/get_one") {
      return {
        body: {
          code: 0,
          msg: "success",
          result: {
            payload: {
              type: 202,
              persistFlag: 1,
              content: JSON.stringify({ aid: "a-1", toolName: "bash", reason: "test", state: "pending" }),
            },
          },
        },
      };
    }
    if (req.path === "/robot/message/update" || req.path === "/robot/conversation/user_setting" || req.path === "/robot/set_online") {
      return { body: { code: 0, msg: "success", result: null } };
    }
    if (req.path === "/robot/group/create") {
      return { body: { code: 0, msg: "success", result: { group_id: "group-1" } } };
    }
    return { status: 404, body: { code: 404, msg: "not found", result: null } };
  });
  const config = { baseUrl: mock.url, robotId: "robot1", robotSecret: "robot-secret", timeoutMs: 5000 };
  return {
    mock,
    config,
    context: {
      logger,
      robot: createRobotServiceForConfig(config),
      robotConfig: config,
    },
  };
}

test("robot send_text_message signs request and builds text payload", async () => {
  const { mock, context } = await makeContext();
  try {
    const tools = createRobotTools();
    const tool = findTool(tools, "send_text_message");
    const result = await tool.handler(
      { conversationType: 0, conversationTarget: "user1", conversationLine: 0, text: "hello" },
      context
    );
    assert.equal(result.messageUid, "1234567890");
    const req = mock.requests.find((item) => item.path === "/robot/message/send");
    assert.ok(req);
    assert.equal(req.headers.rid, "robot1");
    assert.equal(req.headers.sign, sign("robot-secret", req));
    assert.equal(req.body.sender, "robot1");
    assert.deepEqual(req.body.conv, { type: 0, target: "user1", line: 0 });
    assert.equal(req.body.payload.type, 1);
    assert.equal(req.body.payload.persistFlag, 3);
    assert.equal(req.body.payload.searchableContent, "hello");
  } finally {
    await mock.close();
  }
});

test("robot create_group serializes absent member_extra as empty string", async () => {
  const { mock, context } = await makeContext();
  try {
    const tools = createRobotTools();
    const tool = findTool(tools, "create_group");
    const result = await tool.handler(
      { groupInfo: { name: "test-group" }, members: [{ member_id: "userId1", type: 0 }] },
      context
    );
    assert.equal(result.group_id, "group-1");
    const req = mock.requests.find((item) => item.path === "/robot/group/create");
    assert.ok(req);
    assert.match(req.rawBody, /"member_extra":""/);
    assert.doesNotMatch(req.rawBody, /"member_extra":null/);
  } finally {
    await mock.close();
  }
});

test("robot agent_send_question sends type 200 interactive card", async () => {
  const { mock, context } = await makeContext();
  try {
    const tools = createRobotTools();
    const tool = findTool(tools, "agent_send_question");
    const result = await tool.handler(
      {
        conversationType: 1,
        conversationTarget: "group1",
        questions: [{ id: "q1", header: "确认", question: "继续吗？", options: [{ label: "是" }, { label: "否" }] }],
      },
      context
    );
    assert.equal(result.type, 200);
    assert.ok(result.qid);
    const req = mock.requests.find((item) => item.path === "/robot/message/send");
    assert.ok(req);
    assert.equal(req.body.payload.type, 200);
    assert.equal(req.body.payload.persistFlag, 1);
    assert.match(req.body.payload.searchableContent, /继续吗/);
    const content = JSON.parse(req.body.payload.content);
    assert.equal(content.questions[0].id, "q1");
    assert.equal(content.state, "pending");
  } finally {
    await mock.close();
  }
});

test("robot agent_update_approval fetches current card then updates in place", async () => {
  const { mock, context } = await makeContext();
  try {
    const tools = createRobotTools();
    const tool = findTool(tools, "agent_update_approval");
    await tool.handler({ messageUid: "999", state: "approved" }, context);
    const updateReq = mock.requests.find((item) => item.path === "/robot/message/update");
    assert.ok(updateReq);
    assert.equal(String(updateReq.body.messageUid), "999");
    assert.equal(updateReq.body.payload.type, 202);
    const content = JSON.parse(updateReq.body.payload.content);
    assert.equal(content.aid, "a-1");
    assert.equal(content.state, "approved");
  } finally {
    await mock.close();
  }
});

test("robot agent_update_state writes scope=31 JSON state", async () => {
  const { mock, context } = await makeContext();
  try {
    const tools = createRobotTools();
    const tool = findTool(tools, "agent_update_state");
    await tool.handler(
      {
        conversationType: 1,
        conversationTarget: "group1",
        kind: "runtime",
        value: { state: "running", phase: "tool", toolName: "bash" },
      },
      context
    );
    const req = mock.requests.find((item) => item.path === "/robot/conversation/user_setting");
    assert.ok(req);
    assert.equal(req.body.type, 31);
    assert.deepEqual(JSON.parse(req.body.value), { state: "running", phase: "tool", toolName: "bash" });
  } finally {
    await mock.close();
  }
});

test("robot get_message sends exact 64-bit messageUid literal", async () => {
  const { mock, context } = await makeContext();
  try {
    const tools = createRobotTools();
    const tool = findTool(tools, "get_message");
    const result = await tool.handler({ messageUid: "593390215880546177" }, context);
    assert.equal(result.payload.type, 202);
    const req = mock.requests.find((item) => item.path === "/robot/message/get_one");
    assert.ok(req);
    assert.match(req.rawBody, /"messageUid":593390215880546177/);
    assert.doesNotMatch(req.rawBody, /"messageUid":"593390215880546177"/);
  } finally {
    await mock.close();
  }
});
