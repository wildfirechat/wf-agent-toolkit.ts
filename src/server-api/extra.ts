import type { CatalogToolSpec } from "../core/tool.js";
import { adminPost } from "../core/admin-http.js";
import type { ServerApiConfig } from "../core/config.js";

/**
 * JS SDK 1.0.3 还没有收纳的几个 Server API（Java SDK v1.5.1 已提供）。
 * 用直接签名请求补齐，保持 Server API MCP/CLI 的覆盖完整。
 */
export const SERVER_API_EXTRA_CATALOG: CatalogToolSpec[] = [
  {
    name: "admin_user_search_user",
    module: "user",
    method: "searchUser",
    description: "管理员搜索用户（不受用户隐私搜索设置限制）",
    params: [
      { name: "keyword", type: "string", description: "搜索关键词" },
      { name: "searchType", type: "number", optional: true, description: "搜索类型，默认 0" },
      { name: "userType", type: "number", optional: true, description: "用户类型：0-全部, 1-普通用户, 2-机器人，默认 0" },
      { name: "page", type: "number", optional: true, description: "页码，从 0 开始，默认 0" },
    ],
    danger: "read",
    source: "custom",
  },
  {
    name: "admin_user_search_user_by_name",
    module: "user",
    method: "searchUserByName",
    description: "按用户名/昵称模糊搜索用户",
    params: [
      { name: "keyword", type: "string", description: "用户名称关键词" },
      { name: "page", type: "number", optional: true, description: "页码，从 0 开始，默认 0" },
      { name: "count", type: "number", optional: true, description: "每页数量，默认 20，最大 100" },
    ],
    danger: "read",
    source: "custom",
  },
  {
    name: "admin_group_search_group_by_name",
    module: "group",
    method: "searchGroupByName",
    description: "按群组名称模糊搜索群组",
    params: [
      { name: "keyword", type: "string", description: "群组名称关键词" },
      { name: "page", type: "number", optional: true, description: "页码，从 0 开始，默认 0" },
      { name: "count", type: "number", optional: true, description: "每页数量，默认 20，最大 100" },
    ],
    danger: "read",
    source: "custom",
  },
];

export async function invokeExtraServerApi(
  module: string,
  method: string,
  args: Record<string, any>,
  config: ServerApiConfig
): Promise<unknown> {
  const common = {
    baseUrl: config.baseUrl,
    secret: config.secret,
    timeoutMs: config.timeoutMs,
    action: `admin.${module}.${method}`,
  };

  if (module === "user" && method === "searchUser") {
    return adminPost({
      ...common,
      path: "/admin/user/search_user",
      body: {
        keyword: args.keyword,
        searchType: args.searchType ?? 0,
        userType: args.userType ?? 0,
        page: args.page ?? 0,
      },
    });
  }
  if (module === "user" && method === "searchUserByName") {
    return adminPost({
      ...common,
      path: "/admin/user/search_by_name",
      body: {
        keyword: args.keyword,
        page: args.page ?? 0,
        count: args.count ?? 20,
      },
    });
  }
  if (module === "group" && method === "searchGroupByName") {
    return adminPost({
      ...common,
      path: "/admin/group/search",
      body: {
        keyword: args.keyword,
        page: args.page ?? 0,
        count: args.count ?? 20,
      },
    });
  }
  throw new Error(`未实现的 Server API 扩展: ${module}.${method}`);
}
