export { VERSION, PACKAGE_NAME, SERVER_NAME_ROBOT_MCP, SERVER_NAME_SERVER_API_MCP } from "./version.js";

export {
  DEFAULT_IM_SERVER_URL,
  DEFAULT_SERVER_API_URL,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MCP_HOST,
  DEFAULT_ROBOT_MCP_PORT,
  DEFAULT_SERVER_API_MCP_PORT,
  readRobotConfig,
  readServerApiConfig,
  readMcpHttpConfig,
  readToolPolicy,
  safeUrl,
} from "./core/config.js";
export type {
  RobotConfig,
  ServerApiConfig,
  McpHttpConfig,
  ToolPolicy,
  RobotConfigOverrides,
  ServerApiConfigOverrides,
} from "./core/config.js";

export { createLogger, parseLogLevel, truncate } from "./core/logger.js";
export type { LogLevel } from "./core/logger.js";

export {
  AppError,
  ConfigError,
  UsageError,
  WildfireApiError,
  serializeError,
  formatErrorMessage,
} from "./core/errors.js";

export {
  readApiEnvelope,
  isApiSuccess,
  unwrapApiResult,
  toPlain,
  parseApiJson,
  stringifyPlain,
} from "./core/result.js";

export { computeSign, createSignedHeaders } from "./core/signing.js";
export { adminPost, adminPostEnvelope } from "./core/admin-http.js";

export {
  AGENT_MESSAGE_TYPE,
  PERSIST_FLAG,
  CONVERSATION_TYPE,
  makeConversation,
  textPayload,
  imagePayload,
  filePayload,
  makeQuestionContent,
  makeApprovalContent,
  makeGoalContent,
  makeTaskProgressContent,
  makeCommandResultContent,
  digestForAgentContent,
  buildAgentPayload,
  buildQuestionPayload,
  buildApprovalPayload,
  buildGoalPayload,
  buildTaskProgressPayload,
  buildCommandResultPayload,
  parseAgentContent,
} from "./core/message.js";
export type { AgentRef, AgentQuestion, AgentMilestone, AgentTask, Conversation } from "./core/message.js";

export {
  buildAnnotations,
  buildInputSchema,
  buildParamSchema,
  dangerBanner,
  mcpSuccess,
  mcpError,
  applyToolPolicy,
  findTool,
  normalizeKey,
} from "./core/tool.js";
export type {
  DangerLevel,
  ParamDef,
  ParamType,
  ScalarType,
  CatalogToolSpec,
  ToolDefinition,
  ToolContext,
} from "./core/tool.js";

export { startMcpServer } from "./core/mcp-server.js";

export { createRobotTools, createRobotServiceForConfig } from "./robot/tools.js";
export { ROBOT_API_CATALOG } from "./robot/catalog.generated.js";

export {
  getServerApiTools,
  getServerApiToolSpecs,
  configureServerApi,
  findServerApiToolByModuleMethod,
  listServerModules,
} from "./server-api/tools.js";
export { SERVER_API_CATALOG } from "./server-api/catalog.generated.js";
export { SERVER_API_EXTRA_CATALOG } from "./server-api/extra.js";
