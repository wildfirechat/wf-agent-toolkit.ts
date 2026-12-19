#!/usr/bin/env node
/**
 * 从 vendored Wildfire JS SDK 的 JSDoc 生成工具目录。
 *
 * 生成文件：
 *   src/server-api/catalog.generated.ts
 *   src/robot/catalog.generated.ts
 *
 * 用法：node scripts/generate-catalog.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const sdkRoot = path.join(repoRoot, "src/vendor/wildfire-sdk");

const ADMIN_MODULES = [
  ["user", "userAdmin.js"],
  ["message", "messageAdmin.js"],
  ["group", "groupAdmin.js"],
  ["general", "generalAdmin.js"],
  ["relation", "relationAdmin.js"],
  ["chatroom", "chatroomAdmin.js"],
  ["channel", "channelAdmin.js"],
  ["sensitive", "sensitiveAdmin.js"],
  ["moments", "momentsAdmin.js"],
  ["conference", "conferenceAdmin.js"],
  ["mesh", "meshAdmin.js"],
];

const SENSITIVE_WRITE_METHODS = new Set([
  "getUserToken",
  "applicationGetUserInfo",
  "getPresignedUploadUrl",
  "uploadFile",
  "createOrUpdateDevice",
]);

const DESTRUCTIVE_METHODS = new Set([
  "setUserBlockStatus",
  "updateUserBlockStatus",
  "kickoffUserClient",
  "setSystemSetting",
  "stopRtpForward",
  "deleteCallback",
]);

const READ_PREFIX = /^(get|search|list|is|check|exists|healthCheck|query|ping|batchGroupInfos|batchUserInfos)/;
const DESTRUCTIVE_PREFIX = /^(delete|destroy|clear|dismiss|kickoff|recall|remove|import|stop|quit|transfer|broadcast|multicast)/;

function snakeCase(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

function classifyDanger(method) {
  const lower = method.toLowerCase();
  if (SENSITIVE_WRITE_METHODS.has(method)) return "write";
  if (DESTRUCTIVE_METHODS.has(method) || DESTRUCTIVE_PREFIX.test(lower)) return "destructive";
  if (READ_PREFIX.test(method)) return "read";
  return "write";
}

function cleanDoc(doc) {
  return doc
    .replace(/^\/\*\*/, "")
    .replace(/\*\/\s*$/, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*\s?/, "").trimEnd());
}

function parseDoc(doc) {
  const lines = cleanDoc(doc);
  const summaryLines = [];
  const params = [];
  let deprecated = false;
  let sawParam = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("@param")) {
      sawParam = true;
      const match = trimmed.match(/^@param\s+\{([^}]+)\}\s+(\[?)([A-Za-z0-9_.]+)(?:=([^\]]*))?(\]?)(?:\s*-\s*(.*))?$/);
      if (match) {
        params.push({
          type: match[1],
          name: match[3],
          bracketOptional: Boolean(match[2] || match[4] || match[5]),
          description: (match[6] || "").trim(),
        });
      }
      continue;
    }
    if (trimmed.startsWith("@deprecated")) {
      deprecated = true;
      continue;
    }
    if (trimmed.startsWith("@")) {
      sawParam = true;
      continue;
    }
    if (!sawParam) summaryLines.push(trimmed);
  }
  return {
    summary: summaryLines.join(" ").replace(/\s+/g, " ").trim(),
    params,
    deprecated,
  };
}

function parseSignature(sig) {
  const raw = sig.trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const hasDefault = part.includes("=");
      const name = part.split("=")[0].trim().replace(/^\.\.\./, "");
      return { name, hasDefault };
    });
}

function scalarTypeFromDocType(docType) {
  const type = docType.trim();
  if (type === "string" || type === "Buffer") return { type: "string" };
  if (type === "number") return { type: "number" };
  if (type === "boolean") return { type: "boolean" };
  if (type === "object") return { type: "object" };
  if (type === "string[]") return { type: "array", itemType: "string" };
  if (type === "number[]") return { type: "array", itemType: "number" };
  if (type === "object[]") return { type: "array", itemType: "object" };
  if (type === "number|string") return { type: "union", unionTypes: ["number", "string"] };
  if (type === "string|Buffer") return { type: "string", descriptionSuffix: "支持本地文件路径" };
  if (type === "boolean[]") return { type: "array", itemType: "boolean" };
  return { type: "any" };
}

function buildParams(docParams, signatureParams) {
  const topLevelDocs = new Map();
  const nestedDocs = new Map();
  for (const param of docParams) {
    const dot = param.name.indexOf(".");
    if (dot < 0) {
      topLevelDocs.set(param.name, param);
    } else {
      const top = param.name.slice(0, dot);
      const field = param.name.slice(dot + 1);
      if (!nestedDocs.has(top)) nestedDocs.set(top, []);
      nestedDocs.get(top).push({ ...param, field });
    }
  }

  const result = [];
  for (const sig of signatureParams) {
    const doc = topLevelDocs.get(sig.name);
    const docType = doc?.type || "any";
    const mapped = scalarTypeFromDocType(docType);
    const param = {
      name: sig.name,
      type: mapped.type,
      ...(mapped.itemType ? { itemType: mapped.itemType } : {}),
      ...(mapped.unionTypes ? { unionTypes: mapped.unionTypes } : {}),
      ...(doc?.bracketOptional || sig.hasDefault ? { optional: true } : {}),
      ...(doc?.description ? { description: doc.description } : {}),
    };
    if (mapped.descriptionSuffix) {
      param.description = [param.description, mapped.descriptionSuffix].filter(Boolean).join("；");
    }

    const nested = nestedDocs.get(sig.name);
    if (nested && nested.length > 0) {
      const fields = nested
        .filter((item) => !item.field.includes("."))
        .map((item) => {
          const fieldMapped = scalarTypeFromDocType(item.type);
          return {
            name: item.field,
            type: fieldMapped.type,
            ...(fieldMapped.itemType ? { itemType: fieldMapped.itemType } : {}),
            ...(fieldMapped.unionTypes ? { unionTypes: fieldMapped.unionTypes } : {}),
            ...(item.bracketOptional ? { optional: true } : {}),
            ...(item.description ? { description: item.description } : {}),
          };
        });
      if (fields.length > 0 && (param.type === "object" || param.type === "any")) {
        param.type = "object";
        param.fields = fields;
      }
    }
    result.push(param);
  }
  return result;
}

function extractMethods(source, kind) {
  const regex =
    kind === "admin"
      ? /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*static\s+async\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*\{/g
      : /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s+async\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*\{/g;
  const methods = [];
  let match;
  while ((match = regex.exec(source)) !== null) {
    const [, doc, name, signature] = match;
    if (name.startsWith("_")) continue;
    const parsed = parseDoc(doc);
    const signatureParams = parseSignature(signature);
    if (signatureParams.length === 0 && parsed.params.length === 0) {
      // still valid: zero-argument method
    }
    methods.push({
      method: name,
      description: parsed.summary || name,
      deprecated: parsed.deprecated,
      params: buildParams(parsed.params, signatureParams),
    });
  }
  return methods;
}

function makeEntries(moduleName, methods, kind) {
  return methods.map((method) => {
    const prefix = kind === "admin" ? `admin_${moduleName}_` : "robot_";
    return {
      name: prefix + snakeCase(method.method),
      module: kind === "admin" ? moduleName : "robot",
      method: method.method,
      description: method.deprecated ? `${method.description}（已废弃）` : method.description,
      params: method.params,
      danger: classifyDanger(method.method),
      source: "sdk",
    };
  });
}

function checkDuplicates(entries, label) {
  const seen = new Map();
  for (const entry of entries) {
    if (seen.has(entry.name)) {
      console.warn(`[generate-catalog] duplicate ${label} tool name: ${entry.name} (${seen.get(entry.name)} / ${entry.module}.${entry.method})`);
    } else {
      seen.set(entry.name, `${entry.module}.${entry.method}`);
    }
  }
}

function writeCatalog(filePath, exportName, entries) {
  const header = `/* eslint-disable */\n// AUTO-GENERATED by scripts/generate-catalog.mjs. Do not edit by hand.\n// Source: src/vendor/wildfire-sdk (Wildfire JS Server SDK).\nimport type { CatalogToolSpec } from "../core/tool.js";\n\nexport const ${exportName}: CatalogToolSpec[] = [\n`;
  const body = entries.map((entry) => `  ${JSON.stringify(entry, null, 2).replace(/\n/g, "\n  ")}`).join(",\n");
  const footer = `\n];\n`;
  fs.writeFileSync(filePath, header + body + footer, "utf8");
  console.log(`[generate-catalog] wrote ${path.relative(repoRoot, filePath)} (${entries.length} tools)`);
}

const serverEntries = [];
for (const [moduleName, file] of ADMIN_MODULES) {
  const source = fs.readFileSync(path.join(sdkRoot, file), "utf8");
  const methods = extractMethods(source, "admin");
  if (methods.length === 0) {
    console.warn(`[generate-catalog] no methods found in ${file}`);
  }
  serverEntries.push(...makeEntries(moduleName, methods, "admin"));
}
checkDuplicates(serverEntries, "server");

const robotSource = fs.readFileSync(path.join(sdkRoot, "robotService.js"), "utf8");
const robotMethods = extractMethods(robotSource, "robot");
const robotEntries = makeEntries("robot", robotMethods, "robot");
checkDuplicates(robotEntries, "robot");

writeCatalog(path.join(repoRoot, "src/server-api/catalog.generated.ts"), "SERVER_API_CATALOG", serverEntries);
writeCatalog(path.join(repoRoot, "src/robot/catalog.generated.ts"), "ROBOT_API_CATALOG", robotEntries);

console.log(`[generate-catalog] server modules: ${ADMIN_MODULES.length}, robot methods: ${robotEntries.length}`);
