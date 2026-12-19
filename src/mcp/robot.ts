#!/usr/bin/env node
import { readMcpHttpConfig, readRobotConfig, readToolPolicy, safeUrl } from "../core/config.js";
import { createLogger } from "../core/logger.js";
import { applyToolPolicy } from "../core/tool.js";
import { startMcpServer } from "../core/mcp-server.js";
import { createRobotServiceForConfig, createRobotTools } from "../robot/tools.js";
import { createMcpServerWithTools } from "./register-tools.js";
import { SERVER_NAME_ROBOT_MCP, VERSION } from "../version.js";
import type { RobotConfig } from "../core/config.js";

function tryReadRobotConfig(logger: ReturnType<typeof createLogger>): RobotConfig | undefined {
  try {
    return readRobotConfig();
  } catch (error: any) {
    logger.warn(`机器人配置不完整：${error?.message || error}`);
    logger.warn("服务仍可启动并列出工具，但调用机器人工具会失败");
    return undefined;
  }
}

async function main(): Promise<void> {
  const logger = createLogger(SERVER_NAME_ROBOT_MCP);
  const httpConfig = readMcpHttpConfig("robot");
  const config = tryReadRobotConfig(logger);
  const robot = config ? createRobotServiceForConfig(config) : undefined;

  if (config) {
    logger.info(`IM 服务地址: ${safeUrl(config.baseUrl)}`);
    logger.info(`机器人 ID: ${config.robotId}`);
  }

  const allTools = createRobotTools();
  const tools = applyToolPolicy(allTools, readToolPolicy("robot"));
  if (tools.length !== allTools.length) {
    logger.info(`工具策略已启用：注册 ${tools.length}/${allTools.length} 个工具`);
  } else {
    logger.info(`已注册 ${tools.length} 个机器人工具`);
  }

  const context = {
    logger,
    robot,
    robotConfig: config,
  };

  await startMcpServer({
    name: SERVER_NAME_ROBOT_MCP,
    version: VERSION,
    port: httpConfig.port,
    host: httpConfig.host,
    authToken: httpConfig.authToken,
    logger,
    createServer: () => createMcpServerWithTools(SERVER_NAME_ROBOT_MCP, VERSION, tools, context),
  });
}

main().catch((error) => {
  console.error(`[wf-robot-mcp] 启动失败: ${error?.stack || error}`);
  process.exit(1);
});
