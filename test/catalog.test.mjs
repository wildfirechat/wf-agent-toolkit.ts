import test from "node:test";
import assert from "node:assert/strict";
import { ROBOT_API_CATALOG } from "../dist/robot/catalog.generated.js";
import { SERVER_API_CATALOG } from "../dist/server-api/catalog.generated.js";
import { SERVER_API_EXTRA_CATALOG } from "../dist/server-api/extra.js";
import { createRobotTools } from "../dist/robot/tools.js";
import { getServerApiTools, getServerApiToolSpecs, listServerModules } from "../dist/server-api/tools.js";

function assertUniqueNames(items, label) {
  const names = items.map((item) => item.name);
  const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
  assert.deepEqual(duplicates, [], `${label} has duplicate names`);
}

test("server catalog is complete enough and unique", () => {
  assert.ok(SERVER_API_CATALOG.length >= 150, `server catalog only ${SERVER_API_CATALOG.length}`);
  assertUniqueNames(SERVER_API_CATALOG, "server catalog");
  assertUniqueNames(SERVER_API_EXTRA_CATALOG, "server extra catalog");
  const specs = getServerApiToolSpecs();
  assertUniqueNames(specs, "server tool specs");
  assert.ok(specs.some((spec) => spec.name === "admin_user_search_user"));
  assert.ok(specs.some((spec) => spec.name === "admin_user_search_user_by_name"));
  assert.ok(specs.some((spec) => spec.name === "admin_group_search_group_by_name"));
  assert.ok(specs.some((spec) => spec.name === "admin_user_get_user_token"));
  assert.ok(specs.some((spec) => spec.name === "admin_message_broadcast_message"));
});

test("server tools expose handlers, danger and modules", () => {
  const tools = getServerApiTools();
  assert.equal(tools.length, getServerApiToolSpecs().length);
  for (const tool of tools) {
    assert.equal(typeof tool.handler, "function");
    assert.ok(["read", "write", "destructive"].includes(tool.danger));
    assert.ok(tool.module);
    assert.ok(tool.params.every((param) => typeof param.name === "string" && typeof param.type === "string"));
  }
  assert.deepEqual(listServerModules(tools), [
    "channel",
    "chatroom",
    "conference",
    "general",
    "group",
    "mesh",
    "message",
    "moments",
    "relation",
    "sensitive",
    "user",
  ]);
});

test("robot catalog and curated robot tools are complete and unique", () => {
  assert.ok(ROBOT_API_CATALOG.length >= 50);
  assertUniqueNames(ROBOT_API_CATALOG, "robot catalog");
  const tools = createRobotTools();
  assertUniqueNames(tools, "robot tools");
  const names = new Set(tools.map((tool) => tool.name));
  for (const required of [
    "send_message",
    "send_text_message",
    "send_image_message",
    "send_file_message",
    "get_message",
    "get_messages",
    "create_group",
    "upload_file",
    "agent_send_question",
    "agent_update_question",
    "agent_send_approval",
    "agent_update_approval",
    "agent_send_goal",
    "agent_update_goal",
    "agent_send_task_progress",
    "agent_update_task_progress",
    "agent_send_command_result",
    "agent_update_state",
    "robot_set_callback",
    "robot_post_moments_feed",
  ]) {
    assert.ok(names.has(required), `missing robot tool ${required}`);
  }
  for (const tool of tools) {
    assert.equal(typeof tool.handler, "function");
    assert.ok(["read", "write", "destructive"].includes(tool.danger));
  }
});

test("agent interaction tools are marked write and have structured params", () => {
  const tools = createRobotTools();
  const question = tools.find((tool) => tool.name === "agent_send_question");
  assert.equal(question.danger, "write");
  const questions = question.params.find((param) => param.name === "questions");
  assert.equal(questions.type, "array");
  assert.ok(questions.itemFields.some((field) => field.name === "options"));
});
