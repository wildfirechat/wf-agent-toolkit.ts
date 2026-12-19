import { ConfigError } from "./errors.js";

export const DEFAULT_IM_SERVER_URL = "http://localhost";
export const DEFAULT_SERVER_API_URL = "http://localhost:18080";
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MCP_HOST = "127.0.0.1";
export const DEFAULT_ROBOT_MCP_PORT = 3100;
export const DEFAULT_SERVER_API_MCP_PORT = 3101;

export interface RobotConfig {
  baseUrl: string;
  robotId: string;
  robotSecret: string;
  timeoutMs: number;
}

export interface ServerApiConfig {
  baseUrl: string;
  secret: string;
  timeoutMs: number;
}

export interface McpHttpConfig {
  port: number;
  host: string;
  authToken?: string;
}

export interface ToolPolicy {
  readOnly: boolean;
  disabledTools: Set<string>;
  modules?: Set<string>;
}

export interface RobotConfigOverrides {
  baseUrl?: string;
  robotId?: string;
  robotSecret?: string;
  timeoutMs?: number;
}

export interface ServerApiConfigOverrides {
  baseUrl?: string;
  secret?: string;
  timeoutMs?: number;
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function parseTimeoutMs(value: string | undefined, fallback = DEFAULT_TIMEOUT_MS): number {
  if (!value) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new ConfigError(`WF_API_TIMEOUT_MS 必须是正数，当前值: ${value}`);
  }
  return Math.floor(n);
}

export function readRobotConfig(overrides: RobotConfigOverrides = {}): RobotConfig {
  const baseUrl = normalizeBaseUrl(overrides.baseUrl || process.env.WF_IM_SERVER_URL || DEFAULT_IM_SERVER_URL);
  const robotId = (overrides.robotId ?? process.env.WF_ROBOT_ID ?? "").trim();
  const robotSecret = (overrides.robotSecret ?? process.env.WF_ROBOT_SECRET ?? "").trim();
  if (!robotId) {
    throw new ConfigError("缺少机器人 ID：请设置环境变量 WF_ROBOT_ID（CLI 也可用 --robot-id）");
  }
  if (!robotSecret) {
    throw new ConfigError("缺少机器人密钥：请设置环境变量 WF_ROBOT_SECRET（CLI 也可用 --robot-secret）");
  }
  return {
    baseUrl,
    robotId,
    robotSecret,
    timeoutMs: overrides.timeoutMs ?? parseTimeoutMs(process.env.WF_API_TIMEOUT_MS),
  };
}

export function readServerApiConfig(overrides: ServerApiConfigOverrides = {}): ServerApiConfig {
  const baseUrl = normalizeBaseUrl(overrides.baseUrl || process.env.WF_SERVER_API_URL || DEFAULT_SERVER_API_URL);
  const secret = (overrides.secret ?? process.env.WF_SERVER_API_SECRET ?? "").trim();
  if (!secret) {
    throw new ConfigError(
      "缺少 Server API 密钥：请设置环境变量 WF_SERVER_API_SECRET（CLI 也可用 --secret；注意密钥是高权限凭证，不要写进命令历史）"
    );
  }
  return {
    baseUrl,
    secret,
    timeoutMs: overrides.timeoutMs ?? parseTimeoutMs(process.env.WF_API_TIMEOUT_MS),
  };
}

function parsePort(raw: string | undefined, envName: string): number {
  if (raw === undefined || raw.trim() === "") return 0;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new ConfigError(`${envName} 必须是 0-65535 的整数，当前值: ${raw}`);
  }
  return port;
}

export function readMcpHttpConfig(kind: "robot" | "server-api"): McpHttpConfig {
  const portEnv = kind === "robot" ? "WF_ROBOT_MCP_PORT" : "WF_SERVER_API_MCP_PORT";
  const port = parsePort(process.env[portEnv], portEnv);
  let host = (process.env.WF_MCP_HOST || DEFAULT_MCP_HOST).trim();
  if (host === "*") host = "0.0.0.0";
  const authToken = (process.env.WF_MCP_AUTH_TOKEN || "").trim() || undefined;
  return { port, host, authToken };
}

export function readToolPolicy(kind: "robot" | "server-api"): ToolPolicy {
  const prefix = kind === "robot" ? "WF_ROBOT" : "WF_SERVER_API";
  const readOnlyValue = (process.env[`${prefix}_READ_ONLY`] || "").trim().toLowerCase();
  const readOnly = readOnlyValue === "1" || readOnlyValue === "true" || readOnlyValue === "yes";
  const disabled = new Set(
    (process.env[`${prefix}_DISABLED_TOOLS`] || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
  let modules: Set<string> | undefined;
  if (kind === "server-api") {
    const rawModules = (process.env.WF_SERVER_API_MODULES || "").trim();
    if (rawModules) {
      modules = new Set(
        rawModules
          .split(",")
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean)
      );
    }
  }
  return { readOnly, disabledTools: disabled, modules };
}

export function safeUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return value;
  }
}
