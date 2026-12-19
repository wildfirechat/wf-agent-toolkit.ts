import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { runNode, findJsonRpcResponse, startMockServer } from "./helpers.mjs";

const root = process.cwd();
const robotCli = path.join(root, "dist/cli/robot.js");
const serverCli = path.join(root, "dist/cli/server-api.js");
const robotMcp = path.join(root, "dist/mcp/robot.js");
const serverMcp = path.join(root, "dist/mcp/server-api.js");

const INIT = [
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
  }),
  JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  "",
].join("\n");

test("robot MCP stdio lists curated, generated and agent tools", async () => {
  const result = await runNode(robotMcp, [], { input: INIT });
  assert.equal(result.code, 0, result.stderr);
  const response = findJsonRpcResponse(result.stdout, 2);
  assert.ok(response);
  assert.ok(response.result.tools.length >= 70);
  const names = new Set(response.result.tools.map((tool) => tool.name));
  assert.ok(names.has("send_text_message"));
  assert.ok(names.has("agent_send_question"));
  assert.ok(names.has("robot_set_callback"));
});

test("server API MCP stdio lists full admin catalog with annotations", async () => {
  const result = await runNode(serverMcp, [], { input: INIT });
  assert.equal(result.code, 0, result.stderr);
  const response = findJsonRpcResponse(result.stdout, 2);
  assert.ok(response);
  assert.ok(response.result.tools.length >= 158);
  const byName = new Map(response.result.tools.map((tool) => [tool.name, tool]));
  assert.ok(byName.has("admin_user_get_user_by_user_id"));
  assert.ok(byName.has("admin_user_destroy_user"));
  assert.equal(byName.get("admin_user_get_user_by_user_id").annotations.readOnlyHint, true);
  assert.equal(byName.get("admin_user_destroy_user").annotations.destructiveHint, true);
});

test("robot CLI help, version and dry-run work without credentials", async () => {
  const version = await runNode(robotCli, ["--version"]);
  assert.equal(version.code, 0);
  assert.match(version.stdout, /wf-robot/);

  const help = await runNode(robotCli, ["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /agent_send_question/);

  const dryRun = await runNode(robotCli, [
    "send_text_message",
    "--conversation-type",
    "0",
    "--conversation-target",
    "user1",
    "--text",
    "hello",
    "--dry-run",
    "--json",
  ]);
  assert.equal(dryRun.code, 0);
  const parsed = JSON.parse(dryRun.stdout.trim());
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.args.text, "hello");
});

test("server CLI lists modules and dry-runs without secret", async () => {
  const list = await runNode(serverCli, ["list", "--module", "user", "--json"]);
  assert.equal(list.code, 0, list.stderr);
  const tools = JSON.parse(list.stdout.trim());
  assert.ok(Array.isArray(tools));
  assert.ok(tools.every((tool) => tool.module === "user"));

  const dryRun = await runNode(serverCli, [
    "user",
    "getUserByUserId",
    "--userId",
    "u1",
    "--dry-run",
    "--json",
  ]);
  assert.equal(dryRun.code, 0);
  const parsed = JSON.parse(dryRun.stdout.trim());
  assert.equal(parsed.tool, "admin_user_get_user_by_user_id");
  assert.equal(parsed.args.userId, "u1");
});

test("robot and server CLI expose stable agent manifests", async () => {
  const robotManifest = await runNode(robotCli, ["manifest", "send_text_message", "--json"]);
  assert.equal(robotManifest.code, 0, robotManifest.stderr);
  const robotData = JSON.parse(robotManifest.stdout.trim());
  assert.equal(robotData.version, 1);
  assert.equal(robotData.command, "wf-robot");
  assert.equal(robotData.toolCount, 1);
  const robotTool = robotData.tools[0];
  assert.equal(robotTool.name, "send_text_message");
  assert.match(robotTool.usage, /--conversation-type <number>/);
  const conversationType = robotTool.flags.find((flag) => flag.param === "conversationType");
  assert.equal(conversationType.flag, "--conversation-type");
  assert.equal(conversationType.required, true);

  const serverManifest = await runNode(serverCli, ["manifest", "--module", "user", "--json"]);
  assert.equal(serverManifest.code, 0, serverManifest.stderr);
  const serverData = JSON.parse(serverManifest.stdout.trim());
  assert.equal(serverData.version, 1);
  assert.equal(serverData.command, "wf-server-api");
  assert.ok(serverData.toolCount > 0);
  assert.ok(serverData.tools.every((tool) => tool.module === "user"));

  const serverSingle = await runNode(serverCli, ["manifest", "user", "getUserByUserId", "--json"]);
  assert.equal(serverSingle.code, 0, serverSingle.stderr);
  const single = JSON.parse(serverSingle.stdout.trim());
  assert.equal(single.toolCount, 1);
  assert.equal(single.tools[0].name, "admin_user_get_user_by_user_id");
  assert.equal(single.tools[0].flags[0].flag, "--user-id");
});

test("server CLI executes read tool against mock admin API", async () => {
  const mock = await startMockServer((req) => {
    if (req.path === "/admin/user/get_info") {
      return { body: { code: 0, msg: "success", result: { userId: "u1", displayName: "User One" } } };
    }
    return { status: 404, body: { code: 404, msg: "not found", result: null } };
  });
  try {
    const result = await runNode(serverCli, ["user", "getUserByUserId", "--userId", "u1", "--json"], {
      env: {
        WF_SERVER_API_URL: mock.url,
        WF_SERVER_API_SECRET: "admin-secret",
      },
    });
    assert.equal(result.code, 0, result.stderr);
    const parsed = JSON.parse(result.stdout.trim());
    assert.equal(parsed.userId, "u1");
    assert.equal(parsed.displayName, "User One");
  } finally {
    await mock.close();
  }
});

test("robot CLI executes profile tool against mock robot API", async () => {
  const mock = await startMockServer((req) => {
    if (req.path === "/robot/profile") {
      return { body: { code: 0, msg: "success", result: { userId: "robot1", displayName: "Robot" } } };
    }
    return { status: 404, body: { code: 404, msg: "not found", result: null } };
  });
  try {
    const result = await runNode(robotCli, ["get_robot_profile", "--json"], {
      env: {
        WF_IM_SERVER_URL: mock.url,
        WF_ROBOT_ID: "robot1",
        WF_ROBOT_SECRET: "robot-secret",
      },
    });
    assert.equal(result.code, 0, result.stderr);
    const parsed = JSON.parse(result.stdout.trim());
    assert.equal(parsed.displayName, "Robot");
  } finally {
    await mock.close();
  }
});
