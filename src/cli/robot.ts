#!/usr/bin/env node
import { createLogger } from "../core/logger.js";
import { readToolPolicy, safeUrl } from "../core/config.js";
import { applyToolPolicy, findTool } from "../core/tool.js";
import { unwrapApiResult } from "../core/result.js";
import { UsageError } from "../core/errors.js";
import { createRobotServiceForConfig, createRobotTools } from "../robot/tools.js";
import {
  buildAgentManifest,
  formatToolHelp,
  formatToolList,
  parseGlobalOptions,
  printCliError,
  printJson,
  readRobotConfigFromCli,
  robotGeneralHelp,
  runToolCommand,
} from "./common.js";
import { VERSION } from "../version.js";

async function runDoctor(logger: ReturnType<typeof createLogger>, global: ReturnType<typeof parseGlobalOptions>["global"]): Promise<void> {
  const config = readRobotConfigFromCli(global);
  const robot = createRobotServiceForConfig(config);
  const profile = unwrapApiResult(await robot.getProfile(), "robot.getProfile");
  printJson({ ok: true, serverUrl: safeUrl(config.baseUrl), robotId: config.robotId, profile }, global.json);
}

async function main(): Promise<void> {
  const logger = createLogger("wf-robot");
  const parsed = parseGlobalOptions(process.argv.slice(2));
  const { global, positionals, toolTokens } = parsed;
  const allTools = createRobotTools();
  const tools = applyToolPolicy(allTools, readToolPolicy("robot"));

  if (global.version) {
    process.stdout.write(`wf-robot ${VERSION}\n`);
    return;
  }

  if (global.list) {
    if (global.json) {
      printJson(
        tools.map((tool) => ({
          name: tool.name,
          danger: tool.danger,
          description: tool.description,
          params: tool.params,
        })),
        true
      );
    } else {
      process.stdout.write(`${formatToolList(tools)}\n`);
    }
    return;
  }

  if (positionals.length === 0) {
    process.stdout.write(`${robotGeneralHelp("wf-robot", tools)}\n`);
    return;
  }

  if (positionals[0] === "manifest") {
    if (positionals.length > 2) throw new UsageError("manifest 最多接受一个工具名");
    let selected = tools;
    if (positionals[1]) {
      const tool = findTool(tools, positionals[1]);
      if (!tool) throw new UsageError(`未知工具: ${positionals[1]}`);
      selected = [tool];
    }
    printJson(buildAgentManifest("wf-robot", selected), global.json);
    return;
  }

  if (positionals[0] === "list") {
    if (global.json) {
      printJson(
        tools.map((tool) => ({
          name: tool.name,
          danger: tool.danger,
          description: tool.description,
          params: tool.params,
        })),
        true
      );
    } else {
      process.stdout.write(`${formatToolList(tools)}\n`);
    }
    return;
  }

  if (positionals[0] === "doctor") {
    try {
      await runDoctor(logger, global);
    } catch (error) {
      printCliError(error, global.json, logger);
    }
    return;
  }

  const describeMode = positionals[0] === "describe";
  if (describeMode && positionals.length > 2) throw new UsageError("describe 只接受一个工具名");
  if (!describeMode && positionals.length > 1) throw new UsageError(`无法识别的参数: ${positionals.slice(1).join(" ")}`);
  const toolName = describeMode ? positionals[1] : positionals[0];
  if (describeMode && !toolName) throw new UsageError("describe 需要工具名");
  const tool = findTool(tools, toolName);
  if (!tool) {
    throw new UsageError(`未知工具: ${toolName}；运行 "wf-robot list" 查看可用工具`);
  }

  if (describeMode || global.help) {
    process.stdout.write(`${formatToolHelp(tool, `wf-robot ${tool.name}`)}\n`);
    return;
  }

  const context = global.dryRun
    ? { logger }
    : (() => {
        const config = readRobotConfigFromCli(global);
        const robot = createRobotServiceForConfig(config);
        return { logger, robot, robotConfig: config };
      })();
  await runToolCommand({
    tool,
    toolTokens,
    global,
    context,
    usagePrefix: `wf-robot ${tool.name}`,
  });
}

main().catch((error) => {
  printCliError(error, process.argv.includes("--json"), createLogger("wf-robot"));
  process.exitCode = process.exitCode || 1;
});
