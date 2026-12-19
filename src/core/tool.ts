import { z } from "zod";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { Logger } from "./logger.js";
import type { RobotConfig, ServerApiConfig, ToolPolicy } from "./config.js";
import { serializeError } from "./errors.js";
import { stringifyPlain } from "./result.js";

export type DangerLevel = "read" | "write" | "destructive";
export type ParamType = "string" | "number" | "integer" | "boolean" | "object" | "array" | "json" | "union" | "any";
export type ScalarType = "string" | "number" | "integer" | "boolean" | "object" | "any";

export interface ParamDef {
  name: string;
  type: ParamType;
  itemType?: ScalarType;
  unionTypes?: ScalarType[];
  optional?: boolean;
  description?: string;
  fields?: ParamDef[];
  itemFields?: ParamDef[];
  enum?: Array<string | number>;
  min?: number;
  max?: number;
}

export interface CatalogToolSpec {
  name: string;
  module: string;
  method: string;
  description: string;
  params: ParamDef[];
  danger: DangerLevel;
  source?: "sdk" | "custom";
}

export interface ToolContext {
  logger: Logger;
  robot?: any;
  robotConfig?: RobotConfig;
  serverApiConfig?: ServerApiConfig;
}

export interface ToolDefinition {
  name: string;
  title?: string;
  module?: string;
  method?: string;
  description: string;
  params: ParamDef[];
  danger: DangerLevel;
  annotations?: ToolAnnotations;
  handler: (args: Record<string, any>, ctx: ToolContext) => Promise<unknown>;
}

export function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[-_\s]/g, "");
}

export function buildAnnotations(tool: Pick<ToolDefinition, "danger" | "annotations">): ToolAnnotations {
  return {
    readOnlyHint: tool.danger === "read",
    destructiveHint: tool.danger === "destructive",
    idempotentHint: tool.danger === "read",
    openWorldHint: true,
    ...tool.annotations,
  };
}

export function dangerBanner(danger: DangerLevel): string {
  if (danger === "destructive") return "【破坏性操作，请谨慎调用】";
  if (danger === "write") return "【写操作】";
  return "";
}

function scalarSchema(type: ScalarType): z.ZodTypeAny {
  switch (type) {
    case "string":
      return z.string();
    case "number":
      return z.number();
    case "integer":
      return z.number().int();
    case "boolean":
      return z.boolean();
    case "object":
      return z.record(z.string(), z.any());
    case "any":
    default:
      return z.any();
  }
}

function objectSchema(fields: ParamDef[] | undefined): z.ZodTypeAny {
  if (!fields || fields.length === 0) return z.record(z.string(), z.any());
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const field of fields) {
    shape[field.name] = buildParamSchema(field);
  }
  return z.object(shape).passthrough();
}

export function buildParamSchema(param: ParamDef): z.ZodTypeAny {
  let schema: z.ZodTypeAny;
  if (param.enum && param.enum.length > 0) {
    if (param.enum.every((item) => typeof item === "string")) {
      schema = z.enum(param.enum as [string, ...string[]]);
    } else {
      schema = z.union(param.enum.map((item) => z.literal(item)) as unknown as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
    }
  } else {
    switch (param.type) {
      case "string":
      case "number":
      case "integer":
      case "boolean":
      case "any":
        schema = scalarSchema(param.type);
        break;
      case "object":
        schema = objectSchema(param.fields);
        break;
      case "array":
        if (param.itemFields && param.itemFields.length > 0) {
          schema = z.array(objectSchema(param.itemFields));
        } else {
          schema = z.array(scalarSchema(param.itemType || "any"));
        }
        break;
      case "json":
        schema = z.union([z.record(z.string(), z.any()), z.string()]);
        break;
      case "union": {
        const types = param.unionTypes && param.unionTypes.length > 0 ? param.unionTypes : (["string"] as ScalarType[]);
        if (types.length === 1) {
          schema = scalarSchema(types[0]);
        } else {
          schema = z.union(types.map((type) => scalarSchema(type)) as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
        }
        break;
      }
      default:
        schema = z.any();
    }
  }
  if (param.min !== undefined && (param.type === "number" || param.type === "integer")) {
    schema = schema.refine((value) => typeof value !== "number" || value >= param.min!, {
      message: `必须大于等于 ${param.min}`,
    });
  }
  if (param.max !== undefined && (param.type === "number" || param.type === "integer")) {
    schema = schema.refine((value) => typeof value !== "number" || value <= param.max!, {
      message: `必须小于等于 ${param.max}`,
    });
  }
  if (param.description) schema = schema.describe(param.description);
  if (param.optional) schema = schema.optional();
  return schema;
}

export function buildInputSchema(params: ParamDef[]): Record<string, z.ZodTypeAny> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const param of params) {
    shape[param.name] = buildParamSchema(param);
  }
  return shape;
}

export function mcpSuccess(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: stringifyPlain({ ok: true, data }, true),
      },
    ],
  };
}

export function mcpError(error: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: stringifyPlain({ ok: false, error: serializeError(error, false) }, true),
      },
    ],
    isError: true,
  };
}

export function applyToolPolicy(tools: ToolDefinition[], policy: ToolPolicy): ToolDefinition[] {
  const disabled = new Set(Array.from(policy.disabledTools).map((name) => normalizeKey(name)));
  return tools.filter((tool) => {
    if (policy.readOnly && tool.danger !== "read") return false;
    if (disabled.has(normalizeKey(tool.name))) return false;
    if (tool.module && disabled.has(normalizeKey(`${tool.module}.${tool.method || ""}`))) return false;
    if (policy.modules && tool.module && !policy.modules.has(tool.module.toLowerCase())) return false;
    return true;
  });
}

export function findTool(tools: ToolDefinition[], nameOrKey: string): ToolDefinition | undefined {
  const target = normalizeKey(nameOrKey);
  return tools.find((tool) => tool.name === nameOrKey || normalizeKey(tool.name) === target);
}
