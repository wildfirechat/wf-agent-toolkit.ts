#!/usr/bin/env node
import { createLogger } from "../core/logger.js";
import { readToolPolicy, safeUrl } from "../core/config.js";
import { applyToolPolicy, findTool, type ToolDefinition } from "../core/tool.js";
import { UsageError } from "../core/errors.js";
import {
  findServerApiToolByModuleMethod,
  getServerApiTools,
  listServerModules,
} from "../server-api/tools.js";
import {
  buildAgentManifest,
  formatToolHelp,
  formatToolList,
  parseGlobalOptions,
  printCliError,
  printJson,
  readServerConfigFromCli,
  runToolCommand,
  serverGeneralHelp,
  type GlobalOptions,
} from "./common.js";
import { VERSION } from "../version.js";

function findToolsByModule(tools: ToolDefinition[], moduleName: string): ToolDefinition[] {
  const key = moduleName.toLowerCase();
  return tools.filter((tool) => tool.module?.toLowerCase() === key);
}

function printList(tools: ToolDefinition[], global: GlobalOptions, moduleFilter?: string): void {
  let filtered = tools;
  if (moduleFilter) {
    filtered = findToolsByModule(tools, moduleFilter);
    if (filtered.length === 0) {
      throw new UsageError(`未知模块: ${moduleFilter}；可用模块: ${listServerModules(tools).join(", ")}`);
    }
  }
  if (global.json) {
    printJson(
      filtered.map((tool) => ({
        name: tool.name,
        module: tool.module,
        method: tool.method,
        danger: tool.danger,
        description: tool.description,
        params: tool.params,
      })),
      true
    );
    return;
  }
  process.stdout.write(`${formatToolList(filtered, { grouped: true })}\n`);
}

async function runDoctor(logger: ReturnType<typeof createLogger>, global: GlobalOptions): Promise<void> {
  const config = readServerConfigFromCli(global);
  const tools = getServerApiTools();
  const healthTool = tools.find((tool) => tool.name === "admin_general_health_check");
  if (!healthTool) throw new UsageError("找不到 admin_general_health_check 工具");
  const context = { logger, serverApiConfig: config };
  const health = await healthTool.handler({}, context);
  printJson({ ok: true, serverUrl: safeUrl(config.baseUrl), health }, global.json);
}

async function main(): Promise<void> {
  const logger = createLogger("wf-server-api");
  const parsed = parseGlobalOptions(process.argv.slice(2));
  const { global, positionals, toolTokens } = parsed;
  const allTools = getServerApiTools();
  const tools = applyToolPolicy(allTools, readToolPolicy("server-api"));

  if (global.version) {
    process.stdout.write(`wf-server-api ${VERSION}\n`);
    return;
  }

  if (global.list) {
    printList(tools, global, global.module || positionals[1]);
    return;
  }

  if (positionals.length === 0) {
    process.stdout.write(`${serverGeneralHelp("wf-server-api", tools)}\n`);
    return;
  }

  if (positionals[0] === "manifest") {
    let selected = tools;
    if (positionals.length >= 3) {
      if (positionals.length > 3) throw new UsageError("manifest 最多接受 <module> <method>");
      const tool = findServerApiToolByModuleMethod(tools, positionals[1], positionals[2]);
      if (!tool) throw new UsageError(`未知工具: ${positionals[1]} ${positionals[2]}`);
      selected = [tool];
    } else if (positionals.length === 2) {
      const arg = positionals[1];
      const direct = findTool(tools, arg);
      if (direct) {
        selected = [direct];
      } else {
        selected = findToolsByModule(tools, arg);
        if (selected.length === 0) throw new UsageError(`未知模块或工具: ${arg}`);
      }
    } else if (global.module) {
      selected = findToolsByModule(tools, global.module);
      if (selected.length === 0) throw new UsageError(`未知模块: ${global.module}`);
    }
    printJson(buildAgentManifest("wf-server-api", selected), global.json);
    return;
  }

  if (positionals[0] === "list") {
    printList(tools, global, global.module || positionals[1]);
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
  let tool: ToolDefinition | undefined;
  let usagePrefix = "wf-server-api";

  if (describeMode) {
    if (positionals.length > 3) throw new UsageError("describe 只接受 <module> <method> 或 <toolName>");
    const moduleName = positionals[1];
    const methodName = positionals[2];
    if (!moduleName) throw new UsageError("describe 需要 <module> <method> 或 <toolName>");
    if (methodName) {
      tool = findServerApiToolByModuleMethod(tools, moduleName, methodName);
      usagePrefix = `wf-server-api ${moduleName} ${methodName}`;
    } else {
      tool = findTool(tools, moduleName);
      usagePrefix = `wf-server-api ${moduleName}`;
    }
  } else if (positionals.length >= 2) {
    if (positionals.length > 2) throw new UsageError(`无法识别的参数: ${positionals.slice(2).join(" ")}`);
    const [moduleName, methodName] = positionals;
    tool = findServerApiToolByModuleMethod(tools, moduleName, methodName);
    usagePrefix = `wf-server-api ${moduleName} ${methodName}`;
    if (!tool) {
      const moduleTools = findToolsByModule(tools, moduleName);
      if (moduleTools.length > 0) {
        throw new UsageError(
          `模块 ${moduleName} 下没有方法 ${methodName}。可用方法: ${moduleTools
            .map((item) => item.method)
            .filter(Boolean)
            .join(", ")}`
        );
      }
    }
  } else {
    const name = positionals[0];
    tool = findTool(tools, name);
    usagePrefix = `wf-server-api ${name}`;
    if (!tool) {
      const moduleTools = findToolsByModule(tools, name);
      if (moduleTools.length > 0) {
        printList(moduleTools, global, name);
        return;
      }
    }
  }

  if (!tool) {
    throw new UsageError(
      `未知命令: ${positionals.join(" ")}；运行 "wf-server-api list" 查看模块和工具，或使用 <module> <method>`
    );
  }

  if (describeMode || global.help) {
    process.stdout.write(`${formatToolHelp(tool, usagePrefix)}\n`);
    return;
  }

  const context = global.dryRun
    ? { logger }
    : (() => {
        const config = readServerConfigFromCli(global);
        return { logger, serverApiConfig: config };
      })();
  await runToolCommand({ tool, toolTokens, global, context, usagePrefix });
}

main().catch((error) => {
  printCliError(error, process.argv.includes("--json"), createLogger("wf-server-api"));
  process.exitCode = process.exitCode || 1;
});
