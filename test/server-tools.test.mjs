import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { getServerApiTools, resetServerApiConfigForTests } from "../dist/server-api/tools.js";
import { Logger } from "../dist/core/logger.js";
import { WildfireApiError } from "../dist/core/errors.js";
import { startMockServer } from "./helpers.mjs";

const logger = new Logger("test", "error", () => {});

function findTool(tools, name) {
  const tool = tools.find((item) => item.name === name);
  assert.ok(tool, `missing tool ${name}`);
  return tool;
}

function expectedSign(secret, req) {
  return createHash("sha1").update(`${req.headers.nonce}|${secret}|${req.headers.timestamp}`).digest("hex");
}

test("server generated tool calls signed admin API and unwraps result", async () => {
  resetServerApiConfigForTests();
  const mock = await startMockServer((req) => {
    if (req.path === "/admin/user/get_info") {
      return { body: { code: 0, msg: "success", result: { userId: "u1", displayName: "User One" } } };
    }
    if (req.path === "/admin/message/get_one") {
      return { body: { code: 0, msg: "success", result: { messageId: "593390215880546177", payload: { type: 1 } } } };
    }
    return { status: 404, body: { code: 404, msg: "not found", result: null } };
  });
  try {
    const config = { baseUrl: mock.url, secret: "admin-secret", timeoutMs: 5000 };
    const tools = getServerApiTools();
    const tool = findTool(tools, "admin_user_get_user_by_user_id");
    const result = await tool.handler({ userId: "u1" }, { logger, serverApiConfig: config });
    assert.equal(result.displayName, "User One");
    const req = mock.requests.find((item) => item.path === "/admin/user/get_info");
    assert.ok(req);
    assert.equal(req.headers.sign, expectedSign("admin-secret", req));
    assert.deepEqual(req.body, { userId: "u1", includeDeleted: false });
  } finally {
    await mock.close();
  }
});

test("server getMessage sends exact 64-bit messageUid literal", async () => {
  resetServerApiConfigForTests();
  const mock = await startMockServer((req) => {
    if (req.path === "/admin/message/get_one") {
      return { body: { code: 0, msg: "success", result: { messageId: "593390215880546177", payload: { type: 1 } } } };
    }
    return { status: 404, body: { code: 404, msg: "not found", result: null } };
  });
  try {
    const config = { baseUrl: mock.url, secret: "admin-secret", timeoutMs: 5000 };
    const tools = getServerApiTools();
    await findTool(tools, "admin_message_get_message").handler(
      { messageUid: "593390215880546177" },
      { logger, serverApiConfig: config }
    );
    const req = mock.requests.find((item) => item.path === "/admin/message/get_one");
    assert.ok(req);
    assert.match(req.rawBody, /"messageUid":593390215880546177/);
    assert.doesNotMatch(req.rawBody, /"messageUid":"593390215880546177"/);
  } finally {
    await mock.close();
  }
});

test("server custom search tool fills defaults and uses the right endpoint", async () => {
  resetServerApiConfigForTests();
  const mock = await startMockServer((req) => {
    if (req.path === "/admin/user/search_user") {
      return { body: { code: 0, msg: "success", result: { users: [] } } };
    }
    if (req.path === "/admin/group/search") {
      return { body: { code: 0, msg: "success", result: { groups: [] } } };
    }
    return { status: 404, body: { code: 404, msg: "not found", result: null } };
  });
  try {
    const config = { baseUrl: mock.url, secret: "admin-secret", timeoutMs: 5000 };
    const tools = getServerApiTools();
    await findTool(tools, "admin_user_search_user").handler(
      { keyword: "alice" },
      { logger, serverApiConfig: config }
    );
    await findTool(tools, "admin_group_search_group_by_name").handler(
      { keyword: "team", count: 5 },
      { logger, serverApiConfig: config }
    );
    const userSearch = mock.requests.find((item) => item.path === "/admin/user/search_user");
    assert.ok(userSearch);
    assert.deepEqual(userSearch.body, { keyword: "alice", searchType: 0, userType: 0, page: 0 });
    assert.equal(userSearch.headers.sign, expectedSign("admin-secret", userSearch));
    const groupSearch = mock.requests.find((item) => item.path === "/admin/group/search");
    assert.ok(groupSearch);
    assert.deepEqual(groupSearch.body, { keyword: "team", page: 0, count: 5 });
  } finally {
    await mock.close();
  }
});

test("server tool surfaces non-zero API code", async () => {
  resetServerApiConfigForTests();
  const mock = await startMockServer(() => ({ body: { code: 401, msg: "auth failed", result: null } }));
  try {
    const config = { baseUrl: mock.url, secret: "admin-secret", timeoutMs: 5000 };
    const tools = getServerApiTools();
    await assert.rejects(
      () => findTool(tools, "admin_user_get_user_by_user_id").handler({ userId: "u1" }, { logger, serverApiConfig: config }),
      (error) => {
        assert.ok(error instanceof WildfireApiError);
        assert.equal(error.apiCode, 401);
        return true;
      }
    );
  } finally {
    await mock.close();
  }
});

test("server health check uses GET /admin/health", async () => {
  resetServerApiConfigForTests();
  const mock = await startMockServer((req) => {
    if (req.path === "/admin/health") {
      return { body: { code: 0, msg: "success", result: { status: "ok" } } };
    }
    return { status: 404, body: { code: 404, msg: "not found", result: null } };
  });
  try {
    const config = { baseUrl: mock.url, secret: "admin-secret", timeoutMs: 5000 };
    const tools = getServerApiTools();
    const result = await findTool(tools, "admin_general_health_check").handler({}, { logger, serverApiConfig: config });
    assert.equal(result.status, "ok");
    assert.equal(mock.requests[0].method, "GET");
  } finally {
    await mock.close();
  }
});
