import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolContext, ToolDefinition } from "../core/tool.js";
import { buildAnnotations, buildInputSchema, mcpError, mcpSuccess } from "../core/tool.js";

export function createMcpServerWithTools(
  name: string,
  version: string,
  tools: ToolDefinition[],
  context: ToolContext
): McpServer {
  const server = new McpServer({ name, version });
  const seen = new Set<string>();

  for (const tool of tools) {
    if (seen.has(tool.name)) {
      context.logger.warn(`重复的工具名，已跳过: ${tool.name}`);
      continue;
    }
    seen.add(tool.name);

    (server as any).registerTool(
      tool.name,
      {
        title: tool.title || tool.description,
        description: tool.description,
        inputSchema: buildInputSchema(tool.params),
        annotations: buildAnnotations(tool),
      },
      async (args: Record<string, any>) => {
        const argKeys = Object.keys(args || {});
        try {
          if (tool.danger === "read") {
            context.logger.debug(`tool call ${tool.name}`, { argKeys });
          } else {
            context.logger.info(`tool call ${tool.name}`, { danger: tool.danger, argKeys });
          }
          const result = await tool.handler(args || {}, context);
          return mcpSuccess(result);
        } catch (error) {
          context.logger.warn(`tool failed ${tool.name}`, {
            error: error instanceof Error ? error.message : String(error),
          });
          return mcpError(error);
        }
      }
    );
  }

  return server;
}
