#!/usr/bin/env node
import { readMcpHttpConfig, readServerApiConfig, readToolPolicy, safeUrl } from "../core/config.js";
import { createLogger } from "../core/logger.js";
import { applyToolPolicy } from "../core/tool.js";
import { startMcpServer } from "../core/mcp-server.js";
import { getServerApiTools } from "../server-api/tools.js";
import { createMcpServerWithTools } from "./register-tools.js";
import { SERVER_NAME_SERVER_API_MCP, VERSION } from "../version.js";
import type { ServerApiConfig } from "../core/config.js";

function tryReadServerConfig(logger: ReturnType<typeof createLogger>): ServerApiConfig | undefined {
  try {
    return readServerApiConfig();
  } catch (error: any) {
    logger.warn(`Server API 配置不完整：${error?.message || error}`);
    logger.warn("服务仍可启动并列出工具，但调用 Server API 工具会失败");
    return undefined;
  }
}

async function main(): Promise<void> {
  const logger = createLogger(SERVER_NAME_SERVER_API_MCP);
  const httpConfig = readMcpHttpConfig("server-api");
  const config = tryReadServerConfig(logger);

  if (config) {
    logger.info(`Server API 地址: ${safeUrl(config.baseUrl)}`);
    logger.warn("Server API 是高权限接口：请确保 WF_SERVER_API_SECRET 只保存在服务端环境变量中");
  }

  const allTools = getServerApiTools();
  const tools = applyToolPolicy(allTools, readToolPolicy("server-api"));
  if (tools.length !== allTools.length) {
    logger.info(`工具策略已启用：注册 ${tools.length}/${allTools.length} 个工具`);
  } else {
    logger.info(`已注册 ${tools.length} 个 Server API 工具`);
  }

  const context = {
    logger,
    serverApiConfig: config,
  };

  await startMcpServer({
    name: SERVER_NAME_SERVER_API_MCP,
    version: VERSION,
    port: httpConfig.port,
    host: httpConfig.host,
    authToken: httpConfig.authToken,
    logger,
    createServer: () => createMcpServerWithTools(SERVER_NAME_SERVER_API_MCP, VERSION, tools, context),
  });
}

main().catch((error) => {
  console.error(`[wf-server-api-mcp] 启动失败: ${error?.stack || error}`);
  process.exit(1);
});
