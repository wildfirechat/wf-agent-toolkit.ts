import {
  init,
  UserAdmin,
  MessageAdmin,
  GroupAdmin,
  GeneralAdmin,
  RelationAdmin,
  ChatroomAdmin,
  ChannelAdmin,
  SensitiveAdmin,
  MomentsAdmin,
  ConferenceAdmin,
  MeshAdmin,
} from "../vendor/wildfire-sdk/index.js";
import type { ServerApiConfig } from "../core/config.js";
import { ConfigError } from "../core/errors.js";
import { unwrapApiResult } from "../core/result.js";
import { dangerBanner, type CatalogToolSpec, type ToolDefinition } from "../core/tool.js";
import { SERVER_API_CATALOG } from "./catalog.generated.js";
import { SERVER_API_EXTRA_CATALOG, invokeExtraServerApi } from "./extra.js";

const SERVER_MODULES: Record<string, Record<string, any>> = {
  user: UserAdmin,
  message: MessageAdmin,
  group: GroupAdmin,
  general: GeneralAdmin,
  relation: RelationAdmin,
  chatroom: ChatroomAdmin,
  channel: ChannelAdmin,
  sensitive: SensitiveAdmin,
  moments: MomentsAdmin,
  conference: ConferenceAdmin,
  mesh: MeshAdmin,
};

let lastConfigKey = "";

/** 初始化 vendored SDK 的 admin HTTP 单例。相同配置只初始化一次。 */
export function configureServerApi(config: ServerApiConfig): void {
  const key = `${config.baseUrl}|${config.secret}|${config.timeoutMs}`;
  if (key === lastConfigKey) return;
  init(config.baseUrl, config.secret, config.timeoutMs);
  lastConfigKey = key;
}

export function resetServerApiConfigForTests(): void {
  lastConfigKey = "";
}

export function getServerApiToolSpecs(): CatalogToolSpec[] {
  return [...SERVER_API_CATALOG, ...SERVER_API_EXTRA_CATALOG];
}

async function invokeSdkTool(spec: CatalogToolSpec, args: Record<string, any>): Promise<unknown> {
  const moduleClass = SERVER_MODULES[spec.module];
  if (!moduleClass) {
    throw new Error(`未知 Server API 模块: ${spec.module}`);
  }
  const fn = moduleClass[spec.method];
  if (typeof fn !== "function") {
    throw new Error(`Server API 方法不存在: ${spec.module}.${spec.method}`);
  }
  const positional = spec.params.map((param) => args[param.name]);
  const raw = await fn.apply(moduleClass, positional);
  return unwrapApiResult(raw, spec.name);
}

export function getServerApiTools(): ToolDefinition[] {
  return getServerApiToolSpecs().map((spec) => ({
    name: spec.name,
    title: spec.description,
    module: spec.module,
    method: spec.method,
    description: `${dangerBanner(spec.danger)}${spec.description}`,
    params: spec.params,
    danger: spec.danger,
    handler: async (args, ctx) => {
      if (!ctx.serverApiConfig) {
        throw new ConfigError("Server API 未配置：缺少 WF_SERVER_API_URL / WF_SERVER_API_SECRET");
      }
      configureServerApi(ctx.serverApiConfig);
      ctx.logger.debug("server-api call", { tool: spec.name, argKeys: Object.keys(args) });
      if (spec.source === "custom") {
        return invokeExtraServerApi(spec.module, spec.method, args, ctx.serverApiConfig);
      }
      return invokeSdkTool(spec, args);
    },
  }));
}

export function findServerApiToolByModuleMethod(
  tools: ToolDefinition[],
  moduleName: string,
  methodName: string
): ToolDefinition | undefined {
  const moduleKey = moduleName.toLowerCase();
  const methodKey = methodName.toLowerCase().replace(/[-_]/g, "");
  return tools.find(
    (tool) =>
      tool.module?.toLowerCase() === moduleKey &&
      (tool.method || "").toLowerCase().replace(/[-_]/g, "") === methodKey
  );
}

export function listServerModules(tools: ToolDefinition[]): string[] {
  return Array.from(new Set(tools.map((tool) => tool.module).filter(Boolean) as string[])).sort();
}
