import { createInterface } from "node:readline/promises";
import { UsageError, formatErrorMessage, serializeError } from "../core/errors.js";
import { stringifyPlain, toPlain } from "../core/result.js";
import { dangerBanner, normalizeKey, type ParamDef, type ToolDefinition } from "../core/tool.js";
import type { Logger } from "../core/logger.js";
import { readRobotConfig, readServerApiConfig } from "../core/config.js";
import type { RobotConfig, ServerApiConfig } from "../core/config.js";

export interface GlobalOptions {
  json: boolean;
  yes: boolean;
  dryRun: boolean;
  help: boolean;
  version: boolean;
  list: boolean;
  server?: string;
  secret?: string;
  robotId?: string;
  robotSecret?: string;
  timeoutMs?: number;
  module?: string;
}

export interface ParsedArgv {
  positionals: string[];
  toolTokens: string[];
  global: GlobalOptions;
}

function splitOption(token: string): { key: string; value?: string } {
  const index = token.indexOf("=");
  if (index < 0) return { key: token.slice(2) };
  return { key: token.slice(2, index), value: token.slice(index + 1) };
}

export function parseGlobalOptions(argv: string[]): ParsedArgv {
  const global: GlobalOptions = {
    json: false,
    yes: false,
    dryRun: false,
    help: false,
    version: false,
    list: false,
  };
  const rest: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      rest.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith("--")) {
      rest.push(token);
      continue;
    }
    const { key, value } = splitOption(token);
    switch (key) {
      case "json":
        global.json = true;
        break;
      case "yes":
      case "y":
        global.yes = true;
        break;
      case "dry-run":
        global.dryRun = true;
        break;
      case "help":
      case "h":
        global.help = true;
        break;
      case "version":
      case "v":
        global.version = true;
        break;
      case "list":
        global.list = true;
        break;
      case "server":
      case "im-server":
        global.server = value ?? argv[++i];
        if (!global.server) throw new UsageError(`--${key} 需要一个值`);
        break;
      case "secret":
        global.secret = value ?? argv[++i];
        if (!global.secret) throw new UsageError("--secret 需要一个值");
        break;
      case "robot-id":
        global.robotId = value ?? argv[++i];
        if (!global.robotId) throw new UsageError("--robot-id 需要一个值");
        break;
      case "robot-secret":
        global.robotSecret = value ?? argv[++i];
        if (!global.robotSecret) throw new UsageError("--robot-secret 需要一个值");
        break;
      case "timeout":
      case "timeout-ms": {
        const raw = value ?? argv[++i];
        const timeout = Number(raw);
        if (!raw || !Number.isFinite(timeout) || timeout <= 0) throw new UsageError("--timeout 需要正数毫秒值");
        global.timeoutMs = Math.floor(timeout);
        break;
      }
      case "module":
        global.module = value ?? argv[++i];
        if (!global.module) throw new UsageError("--module 需要一个值");
        break;
      default:
        rest.push(token);
    }
  }

  const positionals: string[] = [];
  let toolStart = rest.length;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith("--")) {
      toolStart = i;
      break;
    }
    positionals.push(rest[i]);
  }
  return { positionals, toolTokens: rest.slice(toolStart), global };
}

function parseBoolean(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (value === "true" || value === "1" || value === "yes" || value === "y") return true;
  if (value === "false" || value === "0" || value === "no" || value === "n") return false;
  throw new UsageError(`无法解析布尔值: ${raw}`);
}

function parseNumber(raw: string, integer: boolean): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new UsageError(`无法解析数字: ${raw}`);
  if (integer && !Number.isInteger(value)) throw new UsageError(`需要整数: ${raw}`);
  return value;
}

function parseJson(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error: any) {
    throw new UsageError(`${label} 需要合法 JSON: ${error?.message || error}`);
  }
}

function validateRange(param: ParamDef, value: number): number {
  if (param.min !== undefined && value < param.min) throw new UsageError(`${param.name} 必须 >= ${param.min}`);
  if (param.max !== undefined && value > param.max) throw new UsageError(`${param.name} 必须 <= ${param.max}`);
  return value;
}

function coerceScalar(param: ParamDef, raw: string): unknown {
  let value: unknown;
  switch (param.type) {
    case "string":
      value = raw;
      break;
    case "number":
      value = validateRange(param, parseNumber(raw, false));
      break;
    case "integer":
      value = validateRange(param, parseNumber(raw, true));
      break;
    case "boolean":
      value = parseBoolean(raw);
      break;
    case "object":
      value = coerceObject(param, raw);
      break;
    case "json": {
      const parsed = parseJson(raw, param.name);
      if (parsed === null || typeof parsed !== "object") {
        throw new UsageError(`${param.name} 需要 JSON 对象或数组`);
      }
      value = parsed;
      break;
    }
    case "union":
      // 对 number|string 之类保持字符串，避免 messageUid 等 64 位 ID 丢精度
      value = raw;
      break;
    case "any": {
      try {
        value = JSON.parse(raw);
      } catch {
        value = raw;
      }
      break;
    }
    default:
      value = raw;
  }
  if (param.enum && param.enum.length > 0 && !param.enum.includes(value as string | number)) {
    throw new UsageError(`${param.name} 必须是: ${param.enum.join(", ")}`);
  }
  return value;
}

function coerceObject(param: ParamDef, raw: string | unknown): Record<string, any> {
  const value = typeof raw === "string" ? parseJson(raw, param.name) : raw;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new UsageError(`${param.name} 需要 JSON 对象`);
  }
  const obj = value as Record<string, any>;
  const result: Record<string, any> = { ...obj };
  if (param.fields && param.fields.length > 0) {
    for (const field of param.fields) {
      const present = obj[field.name] !== undefined;
      if (!present) {
        if (!field.optional) throw new UsageError(`${param.name}.${field.name} 是必填字段`);
        continue;
      }
      result[field.name] = coerceField(field, obj[field.name]);
    }
  }
  return result;
}

function coerceField(field: ParamDef, value: unknown): unknown {
  if (value === undefined || value === null) return value;
  if (field.type === "object") {
    return coerceObject(field, value);
  }
  if (field.type === "array") {
    const items = Array.isArray(value) ? value : [value];
    if (field.itemFields && field.itemFields.length > 0) {
      return items.map((item) => coerceObject({ name: field.name, type: "object", fields: field.itemFields }, item));
    }
    const itemType = field.itemType || "any";
    return items.map((item) => {
      if (itemType === "object") return coerceObject({ name: field.name, type: "object" }, item);
      return coerceScalar({ name: field.name, type: itemType }, String(item));
    });
  }
  if (field.type === "json") {
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  if (field.type === "any") {
    return value;
  }
  return coerceScalar(field, String(value));
}

function coerceArray(param: ParamDef, rawValues: string[]): unknown[] {
  let rawItems: string[];
  if (rawValues.length > 1) {
    rawItems = rawValues;
  } else {
    const raw = rawValues[0] ?? "";
    if (raw.trim().startsWith("[")) {
      const parsed = parseJson(raw, param.name);
      if (!Array.isArray(parsed)) throw new UsageError(`${param.name} 需要 JSON 数组`);
      rawItems = parsed.map((item) => (typeof item === "object" ? JSON.stringify(item) : String(item)));
    } else if (param.itemType === "object" || param.itemFields) {
      throw new UsageError(`${param.name} 需要 JSON 数组`);
    } else if (raw.includes(",")) {
      rawItems = raw.split(",").map((item) => item.trim()).filter(Boolean);
    } else {
      rawItems = [raw];
    }
  }

  if (param.itemFields && param.itemFields.length > 0) {
    return rawItems.map((item) => coerceObject({ name: param.name, type: "object", fields: param.itemFields }, item));
  }
  const itemType = param.itemType || "any";
  return rawItems.map((item) => {
    if (itemType === "object") return coerceObject({ name: param.name, type: "object" }, item);
    return coerceScalar({ name: param.name, type: itemType }, item);
  });
}

export function parseToolOptions(tokens: string[], params: ParamDef[]): Record<string, any> {
  const lookup = new Map<string, ParamDef>();
  for (const param of params) lookup.set(normalizeKey(param.name), param);

  const values = new Map<string, string[]>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token.startsWith("--")) {
      throw new UsageError(`无法识别的参数: ${token}（工具选项必须放在命令后面，并以 -- 开头）`);
    }
    const { key, value } = splitOption(token);
    if (!key) throw new UsageError("无效的空选项");
    const param = lookup.get(normalizeKey(key));
    if (!param) {
      throw new UsageError(`未知选项 --${key}；可用选项: ${params.map((item) => `--${item.name}`).join(", ") || "(无)"}`);
    }
    let rawValue = value;
    if (param.type === "boolean") {
      if (rawValue === undefined && i + 1 < tokens.length && /^(true|false|1|0|yes|no|y|n)$/i.test(tokens[i + 1])) {
        rawValue = tokens[++i];
      }
      rawValue = rawValue ?? "true";
    } else if (rawValue === undefined) {
      if (i + 1 >= tokens.length) throw new UsageError(`--${key} 需要一个值`);
      rawValue = tokens[++i];
    }
    if (!values.has(param.name)) values.set(param.name, []);
    values.get(param.name)!.push(rawValue);
  }

  const args: Record<string, any> = {};
  for (const param of params) {
    const rawValues = values.get(param.name);
    if (!rawValues || rawValues.length === 0) {
      if (!param.optional) throw new UsageError(`缺少必填选项 --${param.name}`);
      continue;
    }
    if (param.type === "array") {
      args[param.name] = coerceArray(param, rawValues);
    } else {
      if (rawValues.length > 1) throw new UsageError(`--${param.name} 只能指定一次`);
      args[param.name] = coerceScalar(param, rawValues[0]);
    }
  }
  return args;
}

export function toKebab(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/_/g, "-")
    .toLowerCase();
}

function flagPlaceholder(param: ParamDef): string {
  if (param.type === "boolean") return "";
  if (param.type === "array") return " <json|value,...>";
  if (param.type === "object" || param.type === "json") return " <json>";
  return " <value>";
}

export function formatToolHelp(tool: ToolDefinition, usagePrefix: string): string {
  const lines: string[] = [];
  const banner = dangerBanner(tool.danger);
  if (banner) lines.push(banner);
  lines.push(tool.description);
  lines.push("");
  lines.push(`Usage: ${usagePrefix} [options]`);
  lines.push("");
  if (tool.params.length === 0) {
    lines.push("该工具没有参数。");
  } else {
    lines.push("Options:");
    for (const param of tool.params) {
      const required = param.optional ? "可选" : "必填";
      const type = param.type === "array" ? `array<${param.itemType || "object"}>` : param.type;
      const enumText = param.enum && param.enum.length > 0 ? ` {${param.enum.join("|")}}` : "";
      lines.push(
        `  --${toKebab(param.name)}${flagPlaceholder(param)}  [${required}, ${type}${enumText}] ${param.description || ""}`.trimEnd()
      );
      if (param.fields && param.fields.length > 0) {
        for (const field of param.fields) {
          lines.push(`      ${field.name}${field.optional ? "?" : ""}: ${field.description || ""}`);
        }
      }
    }
  }
  lines.push("");
  if (tool.danger !== "read") {
    lines.push("写操作在非交互环境下需要加 --yes；可先用 --dry-run 查看参数。");
  }
  lines.push("全局选项: --json --yes --dry-run --help --version --list");
  return lines.join("\n");
}

export function formatToolList(tools: ToolDefinition[], options: { grouped?: boolean } = {}): string {
  const lines: string[] = [];
  if (options.grouped) {
    const groups = new Map<string, ToolDefinition[]>();
    for (const tool of tools) {
      const moduleName = tool.module || "other";
      if (!groups.has(moduleName)) groups.set(moduleName, []);
      groups.get(moduleName)!.push(tool);
    }
    for (const moduleName of Array.from(groups.keys()).sort()) {
      lines.push(`\n## ${moduleName}`);
      for (const tool of groups.get(moduleName)!.sort((a, b) => a.name.localeCompare(b.name))) {
        lines.push(`  ${tool.name.padEnd(58)} [${tool.danger}] ${tool.description.split("\n")[0]}`);
      }
    }
  } else {
    for (const tool of tools.sort((a, b) => a.name.localeCompare(b.name))) {
      lines.push(`${tool.name.padEnd(40)} [${tool.danger}] ${tool.description.split("\n")[0]}`);
    }
  }
  return lines.join("\n");
}

export function printJson(value: unknown, compact = false): void {
  process.stdout.write(`${stringifyPlain(value, !compact)}\n`);
}

export function printCliError(error: unknown, json: boolean, logger?: Logger): void {
  if (json) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: serializeError(error, false) })}\n`);
  } else {
    process.stderr.write(`错误: ${formatErrorMessage(error)}\n`);
    if (error instanceof UsageError) {
      process.stderr.write("使用 --help 查看用法。\n");
    }
  }
  if (logger && error instanceof Error && error.stack) logger.debug(error.stack);
  const exitCode = (error as any)?.exitCode;
  process.exitCode = typeof exitCode === "number" ? exitCode : 1;
}

export async function confirmWrite(tool: ToolDefinition, args: Record<string, any>, global: GlobalOptions, logger: Logger): Promise<void> {
  if (tool.danger === "read" || global.dryRun || global.yes) return;
  if (!process.stdin.isTTY) {
    throw new UsageError(`非交互模式执行${tool.danger === "destructive" ? "破坏性" : "写"}操作需要 --yes`);
  }
  const preview = JSON.stringify(toPlain(args));
  const shortPreview = preview.length > 500 ? `${preview.slice(0, 500)}…` : preview;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(`即将执行 ${tool.name} [${tool.danger}]，参数: ${shortPreview}\n确认执行? [y/N] `);
    if (!/^y(es)?$/i.test(answer.trim())) throw new UsageError("已取消");
  } finally {
    rl.close();
  }
  logger.debug(`用户确认执行 ${tool.name}`);
}

export async function runToolCommand(options: {
  tool: ToolDefinition;
  toolTokens: string[];
  global: GlobalOptions;
  context: { logger: Logger; robot?: any; robotConfig?: RobotConfig; serverApiConfig?: ServerApiConfig };
  usagePrefix: string;
}): Promise<void> {
  const { tool, toolTokens, global, context, usagePrefix } = options;
  if (global.help) {
    process.stdout.write(`${formatToolHelp(tool, usagePrefix)}\n`);
    return;
  }
  const args = parseToolOptions(toolTokens, tool.params);
  if (global.dryRun) {
    printJson({ ok: true, dryRun: true, tool: tool.name, danger: tool.danger, args }, global.json);
    return;
  }
  await confirmWrite(tool, args, global, context.logger);
  if (tool.danger === "read") {
    context.logger.debug(`tool call ${tool.name}`, { argKeys: Object.keys(args) });
  } else {
    context.logger.info(`tool call ${tool.name}`, { danger: tool.danger, argKeys: Object.keys(args) });
  }
  const result = await tool.handler(args, context);
  printJson(result, global.json);
}

export function readRobotConfigFromCli(global: GlobalOptions): RobotConfig {
  return readRobotConfig({
    baseUrl: global.server,
    robotId: global.robotId,
    robotSecret: global.robotSecret,
    timeoutMs: global.timeoutMs,
  });
}

export function readServerConfigFromCli(global: GlobalOptions): ServerApiConfig {
  return readServerApiConfig({
    baseUrl: global.server,
    secret: global.secret,
    timeoutMs: global.timeoutMs,
  });
}

export function robotGeneralHelp(programName: string, tools: ToolDefinition[]): string {
  return [
    `${programName} — 野火 IM 机器人 CLI`,
    "",
    "用法:",
    `  ${programName} <tool> [--option value] [--json] [--dry-run] [--yes]`,
    `  ${programName} list`,
    `  ${programName} manifest [tool] --json`,
    `  ${programName} doctor`,
    `  ${programName} describe <tool>`,
    "",
    "环境变量:",
    "  WF_IM_SERVER_URL      机器人 API 地址，默认 http://localhost（社区版端口 80）",
    "  WF_ROBOT_ID           机器人 ID",
    "  WF_ROBOT_SECRET       机器人密钥",
    "  WF_API_TIMEOUT_MS     请求超时，默认 15000",
    "  WF_ROBOT_READ_ONLY=1  只注册只读工具",
    "  WF_ROBOT_DISABLED_TOOLS=name1,name2  禁用指定工具",
    "",
    `共 ${tools.length} 个工具。运行 "${programName} list" 查看。`,
    "示例:",
    `  ${programName} send_text_message --conversation-type 0 --conversation-target user1 --text "hello"`,
    `  ${programName} agent_send_question --conversation-type 1 --conversation-target group1 --questions '[{"id":"q1","question":"继续吗？","options":[{"label":"是"},{"label":"否"}]}]' --yes`,
    "",
  ].join("\n");
}

export function serverGeneralHelp(programName: string, tools: ToolDefinition[]): string {
  const modules = Array.from(new Set(tools.map((tool) => tool.module).filter(Boolean))).sort();
  return [
    `${programName} — 野火 IM Server API（admin）CLI`,
    "",
    "用法:",
    `  ${programName} <module> <method> [--option value] [--json] [--dry-run] [--yes]`,
    `  ${programName} <toolName> [--option value]`,
    `  ${programName} list [--module user]`,
    `  ${programName} manifest [--module user] [<module> <method>] --json`,
    `  ${programName} doctor`,
    "",
    "环境变量:",
    "  WF_SERVER_API_URL       Server API 地址，默认 http://localhost:18080",
    "  WF_SERVER_API_SECRET    admin secret（高权限凭证，禁止写入命令历史/日志）",
    "  WF_API_TIMEOUT_MS       请求超时，默认 15000",
    "  WF_SERVER_API_READ_ONLY=1  只注册只读工具",
    "  WF_SERVER_API_MODULES=user,group  只注册指定模块",
    "  WF_SERVER_API_DISABLED_TOOLS=name1,name2  禁用指定工具",
    "",
    `模块: ${modules.join(", ")}`,
    `共 ${tools.length} 个工具。运行 "${programName} list" 查看。`,
    "示例:",
    `  ${programName} user getUserByUserId --userId user1 --json`,
    `  ${programName} group getGroupMembers --groupId group1 --json`,
    `  ${programName} message sendMessage --sender admin --conversation '{"type":0,"target":"user1","line":0}' --payload '{"type":1,"searchableContent":"hello"}' --yes`,
    "",
  ].join("\n");
}

// ========== Agent 发现清单（manifest） ==========

export interface ManifestFlag {
  /** CLI 参数名，例如 --conversation-type */
  flag: string;
  /** 对应 ParamDef 名称，例如 conversationType */
  param: string;
  required: boolean;
  type: string;
  itemType?: string;
  enum?: Array<string | number>;
  min?: number;
  max?: number;
  description?: string;
  /** false 表示布尔开关，不需要值 */
  takesValue: boolean;
  /** 数组参数可重复传，或传 JSON 数组 */
  repeatable: boolean;
  fields?: ParamDef[];
  itemFields?: ParamDef[];
}

export interface ToolManifest {
  name: string;
  module?: string;
  method?: string;
  danger: string;
  description: string;
  /** 可直接执行的命令行模板（只展开必填参数） */
  usage: string;
  flags: ManifestFlag[];
}

export interface AgentManifest {
  version: 1;
  command: string;
  toolCount: number;
  tools: ToolManifest[];
}

function manifestValueHint(param: ParamDef): string {
  if (param.type === "boolean") return "";
  if (param.type === "object" || param.type === "json") return " <json>";
  if (param.type === "array") {
    return param.itemType === "object" ? " <json-array>" : " <value,...>";
  }
  return ` <${param.type}>`;
}

function toManifestFlag(param: ParamDef): ManifestFlag {
  return {
    flag: `--${toKebab(param.name)}`,
    param: param.name,
    required: !param.optional,
    type: param.type,
    ...(param.itemType ? { itemType: param.itemType } : {}),
    ...(param.enum ? { enum: param.enum } : {}),
    ...(param.min !== undefined ? { min: param.min } : {}),
    ...(param.max !== undefined ? { max: param.max } : {}),
    ...(param.description ? { description: param.description } : {}),
    takesValue: param.type !== "boolean",
    repeatable: param.type === "array",
    ...(param.fields ? { fields: param.fields } : {}),
    ...(param.itemFields ? { itemFields: param.itemFields } : {}),
  };
}

function buildUsage(command: string, tool: ToolDefinition): string {
  const commandPrefix =
    command === "wf-server-api" && tool.module && tool.method
      ? `${command} ${tool.module} ${tool.method}`
      : `${command} ${tool.name}`;
  const requiredFlags = tool.params
    .filter((param) => !param.optional)
    .map((param) => `--${toKebab(param.name)}${manifestValueHint(param)}`);
  const optional = tool.params.some((param) => param.optional) ? " [options]" : "";
  return [commandPrefix, ...requiredFlags].join(" ").concat(optional);
}

export function buildToolManifest(command: string, tool: ToolDefinition): ToolManifest {
  return {
    name: tool.name,
    ...(tool.module ? { module: tool.module } : {}),
    ...(tool.method ? { method: tool.method } : {}),
    danger: tool.danger,
    description: tool.description,
    usage: buildUsage(command, tool),
    flags: tool.params.map(toManifestFlag),
  };
}

export function buildAgentManifest(command: string, tools: ToolDefinition[]): AgentManifest {
  return {
    version: 1,
    command,
    toolCount: tools.length,
    tools: tools.map((tool) => buildToolManifest(command, tool)),
  };
}
