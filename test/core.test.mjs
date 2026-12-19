import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { adminPost, adminPostEnvelope } from "../dist/core/admin-http.js";
import { computeSign, createSignedHeaders } from "../dist/core/signing.js";
import { unwrapApiResult, toPlain, parseApiJson } from "../dist/core/result.js";
import { WildfireApiError } from "../dist/core/errors.js";
import {
  AGENT_MESSAGE_TYPE,
  PERSIST_FLAG,
  buildQuestionPayload,
  buildApprovalPayload,
  buildGoalPayload,
  buildTaskProgressPayload,
  buildCommandResultPayload,
  parseAgentContent,
} from "../dist/core/message.js";
import { startMockServer } from "./helpers.mjs";
import { stringifyWithLongs } from "../dist/vendor/wildfire-sdk/utils/longJson.js";

test("computeSign matches Wildfire SHA1 rule", () => {
  const secret = "secret-key";
  const nonce = "123456";
  const timestamp = "1558350862502";
  const expected = createHash("sha1").update(`${nonce}|${secret}|${timestamp}`).digest("hex");
  assert.equal(computeSign(secret, nonce, timestamp), expected);
  const headers = createSignedHeaders(secret, Number(timestamp), nonce);
  assert.deepEqual(headers, { nonce, timestamp, sign: expected });
});

test("adminPost sends signed headers and unwraps result", async () => {
  const mock = await startMockServer(() => ({
    body: { code: 0, msg: "success", result: { userId: "u1", messageUid: 1234567890 } },
  }));
  try {
    const result = await adminPost({
      baseUrl: mock.url,
      secret: "admin-secret",
      path: "/admin/user/get_info",
      body: { userId: "u1" },
      action: "user.get_info",
    });
    assert.deepEqual(result, { userId: "u1", messageUid: "1234567890" });
    assert.equal(mock.requests.length, 1);
    const req = mock.requests[0];
    assert.equal(req.path, "/admin/user/get_info");
    assert.equal(req.body.userId, "u1");
    assert.equal(req.headers.sign, computeSign("admin-secret", req.headers.nonce, req.headers.timestamp));
  } finally {
    await mock.close();
  }
});

test("adminPost surfaces API error code as WildfireApiError", async () => {
  const mock = await startMockServer(() => ({ body: { code: 100, msg: "bad request", result: null } }));
  try {
    await assert.rejects(
      () => adminPost({ baseUrl: mock.url, secret: "s", path: "/admin/health", action: "health" }),
      (error) => {
        assert.ok(error instanceof WildfireApiError);
        assert.equal(error.apiCode, 100);
        assert.match(error.message, /health/);
        return true;
      }
    );
  } finally {
    await mock.close();
  }
});

test("adminPostEnvelope handles empty response", async () => {
  const mock = await startMockServer(() => ({ body: undefined }));
  try {
    const envelope = await adminPostEnvelope({ baseUrl: mock.url, secret: "s", path: "/admin/health" });
    assert.equal(envelope.code, 0);
    assert.equal(envelope.result, null);
  } finally {
    await mock.close();
  }
});

test("unwrapApiResult returns data or throws", () => {
  assert.equal(unwrapApiResult({ code: 0, msg: "success", result: { ok: 1 } }, "x").ok, 1);
  assert.throws(() => unwrapApiResult({ code: 7, msg: "nope", result: {} }, "x"), WildfireApiError);
});

test("toPlain handles buffers and 64-bit ids", () => {
  const value = {
    messageUid: 574459227613954178n,
    buf: Buffer.from("x"),
    nested: { messageId: 123 },
    secret: "robot-secret",
    token: "keep-token",
    password: "p",
  };
  assert.deepEqual(toPlain(value), {
    messageUid: "574459227613954178",
    buf: { type: "Buffer", length: 1 },
    nested: { messageId: "123" },
    secret: "robot-secret",
    token: "keep-token",
    password: "p",
  });
});

test("stringifyWithLongs emits exact 64-bit number literals", () => {
  const text = stringifyWithLongs({ messageUid: "593390215880546177", userId: "123", nested: { beforeUid: "0" } });
  assert.equal(text, '{"messageUid":593390215880546177,"userId":"123","nested":{"beforeUid":0}}');
});

test("parseApiJson converts long message ids to strings", () => {
  const value = parseApiJson('{"code":0,"result":{"messageUid":574459227613954178,"messageId":12}}');
  assert.equal(value.result.messageUid, "574459227613954178");
  assert.equal(value.result.messageId, "12");
});

test("agent question payload has type 200, persistFlag 1, qid and digest", () => {
  const payload = buildQuestionPayload({
    qid: "q-1",
    questions: [{ id: "q1", header: "确认", question: "继续吗？", options: [{ label: "是" }, { label: "否" }] }],
  });
  assert.equal(payload.type, AGENT_MESSAGE_TYPE.question);
  assert.equal(payload.persistFlag, PERSIST_FLAG.persist);
  assert.match(payload.searchableContent, /继续吗/);
  const content = parseAgentContent(payload);
  assert.equal(content.qid, "q-1");
  assert.equal(content.state, "pending");
  assert.equal(content.questions[0].id, "q1");
});

test("agent approval/goal/task/command payloads have expected protocol fields", () => {
  const approval = buildApprovalPayload({ aid: "a-1", toolName: "bash", reason: "rm -rf dist" });
  assert.equal(approval.type, 202);
  assert.equal(parseAgentContent(approval).state, "pending");

  const goal = buildGoalPayload({ gid: "g-1", title: "升级 IM", state: "active", progress: 35 });
  assert.equal(goal.type, 206);
  const goalContent = parseAgentContent(goal);
  assert.equal(goalContent.ver, 2);
  assert.equal(goalContent.title, "升级 IM");
  assert.equal(goalContent.objective, "升级 IM");
  assert.equal(goalContent.phase, "active");

  const task = buildTaskProgressPayload({
    flowId: "f-1",
    tasks: [{ id: "t1", label: "write code", status: "running" }],
  });
  assert.equal(task.type, 208);
  assert.match(task.searchableContent, /运行中/);

  const commandResult = buildCommandResultPayload({ op: "dirs", seq: 9, robotId: "robot1", dirs: ["a", "b"] });
  assert.equal(commandResult.type, 209);
  assert.equal(commandResult.persistFlag, PERSIST_FLAG.transparent);
  assert.equal(commandResult.searchableContent, "");
});
