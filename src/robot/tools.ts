import fs from "node:fs/promises";
import path from "node:path";
import RobotService from "../vendor/wildfire-sdk/robotService.js";
import type { ToolContext } from "../core/tool.js";
import { AppError, ConfigError } from "../core/errors.js";
import { unwrapApiResult } from "../core/result.js";
import { dangerBanner, type ParamDef, type ToolDefinition } from "../core/tool.js";
import {
  AGENT_MESSAGE_TYPE,
  buildAgentPayload,
  buildQuestionPayload,
  buildApprovalPayload,
  buildGoalPayload,
  buildTaskProgressPayload,
  buildCommandResultPayload,
  makeConversation,
  makeQuestionContent,
  makeApprovalContent,
  makeGoalContent,
  makeTaskProgressContent,
  makeCommandResultContent,
  parseAgentContent,
  textPayload,
  imagePayload,
  filePayload,
  type AgentRef,
} from "../core/message.js";
import { downloadToTempFile, generateImageThumbnail, safeUnlink } from "./media.js";
import { ROBOT_API_CATALOG } from "./catalog.generated.js";

const CURATED_ROBOT_METHODS = new Set([
  "sendMessage",
  "sendMessageWithOptions",
  "replyMessage",
  "recallMessage",
  "updateMessage",
  "getMessage",
  "getMessages",
  "getUserInfo",
  "getUserInfoByMobile",
  "getUserInfoByName",
  "getUserInfoByEmail",
  "getBatchUsers",
  "getOwnerFriendList",
  "searchUserByDisplayName",
  "getUserRobots",
  "getProfile",
  "updateProfile",
  "setOnline",
  "createGroup",
  "getGroupInfo",
  "dismissGroup",
  "transferGroup",
  "modifyGroupInfo",
  "getGroupMembers",
  "getGroupMember",
  "addGroupMembers",
  "setGroupManager",
  "muteGroupMember",
  "allowGroupMember",
  "kickoffGroupMembers",
  "quitGroup",
  "setGroupMemberAlias",
  "setGroupMemberExtra",
  "uploadFile",
  "updateConversationUserSetting",
]);

function getRobot(ctx: ToolContext): any {
  if (ctx.robot) return ctx.robot;
  if (!ctx.robotConfig) {
    throw new ConfigError("机器人未配置：缺少 WF_IM_SERVER_URL / WF_ROBOT_ID / WF_ROBOT_SECRET");
  }
  return new RobotService(
    ctx.robotConfig.baseUrl,
    ctx.robotConfig.robotId,
    ctx.robotConfig.robotSecret,
    ctx.robotConfig.timeoutMs
  );
}

function getRobotId(ctx: ToolContext): string {
  if (!ctx.robotConfig?.robotId) {
    throw new ConfigError("机器人未配置：缺少 WF_ROBOT_ID");
  }
  return ctx.robotConfig.robotId;
}

function conversationFromArgs(args: Record<string, any>) {
  return makeConversation(
    Number(args.conversationType ?? 0),
    String(args.conversationTarget ?? ""),
    Number(args.conversationLine ?? 0)
  );
}

function assertConversation(args: Record<string, any>): void {
  if (!args.conversationTarget) {
    throw new AppError("conversationTarget 不能为空", { code: "INVALID_ARGUMENT" });
  }
}

function asObject(value: unknown, label: string): Record<string, any> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, any>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      /* fallthrough */
    }
  }
  throw new AppError(`${label} 必须是 JSON 对象`, { code: "INVALID_ARGUMENT" });
}

function messageUidOf(result: any): string {
  return String(result?.messageUid ?? result?.messageUidString ?? result?.uid ?? "");
}

async function sendPayload(
  robot: any,
  ctx: ToolContext,
  conversation: ReturnType<typeof conversationFromArgs>,
  payload: Record<string, any>,
  toUsers?: string[]
): Promise<unknown> {
  const robotId = getRobotId(ctx);
  const raw = toUsers
    ? await robot.sendMessageWithOptions(robotId, conversation, payload, toUsers)
    : await robot.sendMessage(robotId, conversation, payload);
  return unwrapApiResult(raw, "robot.sendMessage");
}

async function fetchMessagePayload(robot: any, messageUid: string): Promise<Record<string, any>> {
  const result: any = unwrapApiResult(await robot.getMessage(messageUid), "robot.getMessage");
  const payload = result?.payload ?? result?.message?.payload ?? (result?.type !== undefined ? result : undefined);
  if (!payload || typeof payload !== "object") {
    throw new AppError(`消息 ${messageUid} 没有 payload，无法更新卡片`, { code: "MESSAGE_PAYLOAD_MISSING" });
  }
  return payload as Record<string, any>;
}

async function updateAgentCard(
  robot: any,
  messageUid: string,
  expectedType: number,
  content: Record<string, any>
): Promise<unknown> {
  const existing = await fetchMessagePayload(robot, messageUid);
  const actualType = Number(existing.type);
  if (Number.isFinite(actualType) && actualType !== expectedType) {
    throw new AppError(`消息 ${messageUid} 类型是 ${actualType}，不是预期的 ${expectedType}`, {
      code: "CARD_TYPE_MISMATCH",
    });
  }
  const payload = buildAgentPayload(expectedType, content, { extra: existing.extra });
  const raw = await robot.updateMessage(messageUid, payload);
  unwrapApiResult(raw, "robot.updateMessage");
  return { messageUid, type: expectedType, content };
}

async function handleSendImage(args: Record<string, any>, ctx: ToolContext, withOptions: boolean): Promise<unknown> {
  assertConversation(args);
  const robot = getRobot(ctx);
  const conversation = conversationFromArgs(args);
  let sourcePath = args.filePath ? String(args.filePath) : "";
  let cleanup = false;
  if (!sourcePath) {
    if (!args.imageUrl) throw new AppError("必须提供 filePath 或 imageUrl", { code: "INVALID_ARGUMENT" });
    sourcePath = await downloadToTempFile(String(args.imageUrl));
    cleanup = true;
  }
  try {
    const thumb = await generateImageThumbnail(sourcePath);
    const uploaded: any = unwrapApiResult(await robot.uploadFile(sourcePath, 1), "robot.uploadFile");
    const downloadUrl = typeof uploaded === "string" ? uploaded : uploaded?.downloadUrl || uploaded?.url;
    if (!downloadUrl) throw new AppError("图片上传成功但没有返回下载地址", { code: "UPLOAD_URL_MISSING" });
    const payload = imagePayload({
      downloadUrl,
      thumbnailBase64: thumb.base64,
      width: thumb.width,
      height: thumb.height,
      name: args.name ? String(args.name) : path.basename(sourcePath),
    });
    return sendPayload(robot, ctx, conversation, payload, withOptions ? args.toUsers : undefined);
  } finally {
    if (cleanup) await safeUnlink(sourcePath);
  }
}

async function handleSendFile(args: Record<string, any>, ctx: ToolContext, withOptions: boolean): Promise<unknown> {
  assertConversation(args);
  const robot = getRobot(ctx);
  const conversation = conversationFromArgs(args);
  if (args.filePath) {
    const filePath = String(args.filePath);
    const stat = await fs.stat(filePath);
    const name = args.fileName ? String(args.fileName) : path.basename(filePath);
    const uploaded: any = unwrapApiResult(await robot.uploadFile(filePath, 4), "robot.uploadFile");
    const downloadUrl = typeof uploaded === "string" ? uploaded : uploaded?.downloadUrl || uploaded?.url;
    if (!downloadUrl) throw new AppError("文件上传成功但没有返回下载地址", { code: "UPLOAD_URL_MISSING" });
    const payload = filePayload({ downloadUrl, name, size: stat.size });
    return sendPayload(robot, ctx, conversation, payload, withOptions ? args.toUsers : undefined);
  }
  if (args.fileUrl) {
    if (!args.fileName) throw new AppError("fileUrl 模式下 fileName 必填", { code: "INVALID_ARGUMENT" });
    const payload = filePayload({
      downloadUrl: String(args.fileUrl),
      name: String(args.fileName),
      size: Number(args.fileSize ?? 0),
    });
    return sendPayload(robot, ctx, conversation, payload, withOptions ? args.toUsers : undefined);
  }
  throw new AppError("必须提供 filePath 或 fileUrl", { code: "INVALID_ARGUMENT" });
}

function conversationParams(): ParamDef[] {
  return [
    {
      name: "conversationType",
      type: "number",
      description: "会话类型: 0-单聊, 1-群聊, 2-聊天室, 3-频道, 4-客服",
      min: 0,
      max: 4,
    },
    { name: "conversationTarget", type: "string", description: "会话目标 ID（用户/群组/聊天室/频道）" },
    { name: "conversationLine", type: "number", optional: true, description: "会话线路，默认 0" },
  ];
}

function toUsersParam(): ParamDef {
  return { name: "toUsers", type: "array", itemType: "string", optional: true, description: "指定接收用户 ID 列表" };
}

function payloadParam(): ParamDef {
  return { name: "payload", type: "json", description: "消息 payload 对象（也接受 JSON 字符串）" };
}

function messageUidParam(): ParamDef {
  return { name: "messageUid", type: "string", description: "消息 UID，必须是字符串以避免 64 位精度丢失" };
}

function toLinesParam(): ParamDef {
  return { name: "toLines", type: "array", itemType: "number", optional: true, description: "消息同步到的线路列表" };
}

function notifyMessageParam(): ParamDef {
  return { name: "notifyMessage", type: "json", optional: true, description: "通知消息 payload" };
}

function agentRefParam(): ParamDef {
  return {
    name: "agent",
    type: "object",
    optional: true,
    description: "Agent 身份信封",
    fields: [
      { name: "provider", type: "string", description: "Agent provider，例如 dsh/openclaw" },
      { name: "agentId", type: "string", description: "provider 内唯一的 agent id" },
      { name: "label", type: "string", optional: true, description: "展示名" },
      { name: "model", type: "string", optional: true, description: "当前模型" },
    ],
  };
}

function extraParam(): ParamDef {
  return { name: "extra", type: "string", optional: true, description: "消息 extra 字段" };
}

function questionsParam(): ParamDef {
  return {
    name: "questions",
    type: "array",
    description: "问题列表",
    itemFields: [
      { name: "id", type: "string", description: "问题 id" },
      { name: "header", type: "string", optional: true, description: "标题" },
      { name: "question", type: "string", description: "问题正文" },
      { name: "detail", type: "string", optional: true, description: "补充说明" },
      {
        name: "options",
        type: "array",
        optional: true,
        description: "选项",
        itemFields: [
          { name: "label", type: "string", description: "选项文案" },
          { name: "description", type: "string", optional: true, description: "选项说明" },
        ],
      },
      { name: "multiSelect", type: "boolean", optional: true, description: "是否多选" },
      {
        name: "intent",
        type: "object",
        optional: true,
        description: "意图",
        fields: [
          { name: "kind", type: "string", description: "意图类型，例如 plan-review" },
          { name: "approve", type: "string", description: "批准按钮文案" },
        ],
      },
    ],
  };
}

function tasksParam(): ParamDef {
  return {
    name: "tasks",
    type: "array",
    description: "任务列表",
    itemFields: [
      { name: "id", type: "string", description: "任务 id" },
      { name: "label", type: "string", description: "任务标题" },
      { name: "kind", type: "string", optional: true, description: "任务类型，例如 subagent/job/step/tool/phase" },
      { name: "status", type: "string", optional: true, description: "running/done/failed/cancelled/waiting" },
      { name: "detail", type: "string", optional: true, description: "当前说明" },
      { name: "reason", type: "string", optional: true, description: "失败原因" },
      { name: "progress", type: "number", optional: true, description: "进度 0-100" },
      { name: "updatedAt", type: "number", optional: true, description: "更新时间（Unix ms）" },
    ],
  };
}

function milestonesParam(): ParamDef {
  return {
    name: "milestones",
    type: "array",
    optional: true,
    description: "里程碑列表",
    itemFields: [
      { name: "label", type: "string", description: "里程碑文案" },
      { name: "done", type: "boolean", description: "是否完成" },
    ],
  };
}

const CURATED_TOOLS: ToolDefinition[] = [
  {
    name: "send_message",
    description: "发送消息",
    danger: "write",
    params: [...conversationParams(), payloadParam()],
    handler: async (args, ctx) => {
      assertConversation(args);
      return sendPayload(getRobot(ctx), ctx, conversationFromArgs(args), asObject(args.payload, "payload"));
    },
  },
  {
    name: "send_message_with_options",
    description: "发送消息（可指定接收用户）",
    danger: "write",
    params: [...conversationParams(), payloadParam(), toUsersParam()],
    handler: async (args, ctx) => {
      assertConversation(args);
      return sendPayload(getRobot(ctx), ctx, conversationFromArgs(args), asObject(args.payload, "payload"), args.toUsers);
    },
  },
  {
    name: "reply_message",
    description: "回复消息",
    danger: "write",
    params: [
      messageUidParam(),
      payloadParam(),
      { name: "only2Sender", type: "boolean", optional: true, description: "是否只回复给原发送者，默认 false" },
    ],
    handler: async (args, ctx) => {
      const robot = getRobot(ctx);
      return unwrapApiResult(
        await robot.replyMessage(String(args.messageUid), asObject(args.payload, "payload"), Boolean(args.only2Sender)),
        "robot.replyMessage"
      );
    },
  },
  {
    name: "recall_message",
    description: "撤回机器人发送的消息",
    danger: "destructive",
    params: [messageUidParam()],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).recallMessage(String(args.messageUid)), "robot.recallMessage"),
  },
  {
    name: "update_message",
    description: "更新消息内容（Agent 卡片原地更新也走这个接口）",
    danger: "write",
    params: [
      messageUidParam(),
      payloadParam(),
      { name: "distribute", type: "boolean", optional: true, description: "是否分发给在线用户，默认 true" },
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).updateMessage(
          String(args.messageUid),
          asObject(args.payload, "payload"),
          args.distribute === undefined ? true : Boolean(args.distribute)
        ),
        "robot.updateMessage"
      ),
  },
  {
    name: "send_text_message",
    description: "发送文本消息（自动构造文本 payload）",
    danger: "write",
    params: [
      ...conversationParams(),
      { name: "text", type: "string", description: "文本内容" },
      { name: "mentionedType", type: "number", optional: true, description: "提醒类型" },
      { name: "mentionedTargets", type: "array", itemType: "string", optional: true, description: "提醒目标用户" },
    ],
    handler: async (args, ctx) => {
      assertConversation(args);
      const payload = textPayload(String(args.text), {
        mentionedType: args.mentionedType,
        mentionedTargets: args.mentionedTargets,
      });
      return sendPayload(getRobot(ctx), ctx, conversationFromArgs(args), payload);
    },
  },
  {
    name: "send_text_message_with_options",
    description: "发送文本消息（可指定接收用户）",
    danger: "write",
    params: [
      ...conversationParams(),
      { name: "text", type: "string", description: "文本内容" },
      toUsersParam(),
      { name: "mentionedType", type: "number", optional: true, description: "提醒类型" },
      { name: "mentionedTargets", type: "array", itemType: "string", optional: true, description: "提醒目标用户" },
    ],
    handler: async (args, ctx) => {
      assertConversation(args);
      const payload = textPayload(String(args.text), {
        mentionedType: args.mentionedType,
        mentionedTargets: args.mentionedTargets,
      });
      return sendPayload(getRobot(ctx), ctx, conversationFromArgs(args), payload, args.toUsers);
    },
  },
  {
    name: "send_image_message",
    description: "发送图片消息（filePath 为本机路径，imageUrl 为网络图片；自动生成缩略图并上传）",
    danger: "write",
    params: [
      ...conversationParams(),
      { name: "filePath", type: "string", optional: true, description: "MCP 服务端本机图片路径（与 imageUrl 二选一）" },
      { name: "imageUrl", type: "string", optional: true, description: "网络图片 URL（与 filePath 二选一）" },
      { name: "name", type: "string", optional: true, description: "图片展示名/搜索文本" },
    ],
    handler: async (args, ctx) => handleSendImage(args, ctx, false),
  },
  {
    name: "send_image_message_with_options",
    description: "发送图片消息（可指定接收用户；filePath 或 imageUrl）",
    danger: "write",
    params: [
      ...conversationParams(),
      { name: "filePath", type: "string", optional: true, description: "MCP 服务端本机图片路径（与 imageUrl 二选一）" },
      { name: "imageUrl", type: "string", optional: true, description: "网络图片 URL（与 filePath 二选一）" },
      { name: "name", type: "string", optional: true, description: "图片展示名/搜索文本" },
      toUsersParam(),
    ],
    handler: async (args, ctx) => handleSendImage(args, ctx, true),
  },
  {
    name: "send_file_message",
    description: "发送文件消息（filePath 本机文件自动上传；fileUrl 直接发送网络链接）",
    danger: "write",
    params: [
      ...conversationParams(),
      { name: "filePath", type: "string", optional: true, description: "MCP 服务端本机文件路径（与 fileUrl 二选一）" },
      { name: "fileUrl", type: "string", optional: true, description: "网络文件 URL（与 filePath 二选一）" },
      { name: "fileName", type: "string", optional: true, description: "文件名；fileUrl 模式必填" },
      { name: "fileSize", type: "number", optional: true, description: "文件大小（字节），fileUrl 模式可填" },
    ],
    handler: async (args, ctx) => handleSendFile(args, ctx, false),
  },
  {
    name: "send_file_message_with_options",
    description: "发送文件消息（可指定接收用户）",
    danger: "write",
    params: [
      ...conversationParams(),
      { name: "filePath", type: "string", optional: true, description: "MCP 服务端本机文件路径（与 fileUrl 二选一）" },
      { name: "fileUrl", type: "string", optional: true, description: "网络文件 URL（与 filePath 二选一）" },
      { name: "fileName", type: "string", optional: true, description: "文件名；fileUrl 模式必填" },
      { name: "fileSize", type: "number", optional: true, description: "文件大小（字节），fileUrl 模式可填" },
      toUsersParam(),
    ],
    handler: async (args, ctx) => handleSendFile(args, ctx, true),
  },
  {
    name: "get_user_info",
    description: "获取用户信息",
    danger: "read",
    params: [{ name: "userId", type: "string", description: "用户 ID" }],
    handler: async (args, ctx) => unwrapApiResult(await getRobot(ctx).getUserInfo(String(args.userId)), "robot.getUserInfo"),
  },
  {
    name: "get_user_info_by_mobile",
    description: "通过手机号获取用户信息",
    danger: "read",
    params: [{ name: "mobile", type: "string", description: "手机号" }],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).getUserInfoByMobile(String(args.mobile)), "robot.getUserInfoByMobile"),
  },
  {
    name: "get_user_info_by_name",
    description: "通过用户名获取用户信息",
    danger: "read",
    params: [{ name: "userName", type: "string", description: "用户名" }],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).getUserInfoByName(String(args.userName)), "robot.getUserInfoByName"),
  },
  {
    name: "get_user_info_by_email",
    description: "通过邮箱获取用户信息",
    danger: "read",
    params: [{ name: "email", type: "string", description: "邮箱" }],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).getUserInfoByEmail(String(args.email)), "robot.getUserInfoByEmail"),
  },
  {
    name: "get_batch_users",
    description: "批量获取用户信息",
    danger: "read",
    params: [{ name: "userIds", type: "array", itemType: "string", description: "用户 ID 列表" }],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).getBatchUsers(args.userIds), "robot.getBatchUsers"),
  },
  {
    name: "get_owner_friend_list",
    description: "获取机器人 owner 的好友列表",
    danger: "read",
    params: [],
    handler: async (_args, ctx) => unwrapApiResult(await getRobot(ctx).getOwnerFriendList(), "robot.getOwnerFriendList"),
  },
  {
    name: "search_user_by_display_name",
    description: "根据昵称搜索用户",
    danger: "read",
    params: [{ name: "keyword", type: "string", description: "搜索关键词" }],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).searchUserByDisplayName(String(args.keyword)), "robot.searchUserByDisplayName"),
  },
  {
    name: "get_user_robots",
    description: "获取指定用户拥有的机器人列表",
    danger: "read",
    params: [{ name: "userId", type: "string", description: "用户 ID" }],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).getUserRobots(String(args.userId)), "robot.getUserRobots"),
  },
  {
    name: "get_robot_profile",
    description: "获取机器人资料",
    danger: "read",
    params: [],
    handler: async (_args, ctx) => unwrapApiResult(await getRobot(ctx).getProfile(), "robot.getProfile"),
  },
  {
    name: "update_robot_profile",
    description: "更新机器人资料",
    danger: "write",
    params: [
      {
        name: "type",
        type: "number",
        description: "资料类型: 0-显示名, 1-头像, 2-性别, 3-手机号, 4-邮箱, 5-地址, 6-公司, 7-社交, 8-extra",
        min: 0,
        max: 8,
      },
      { name: "value", type: "string", description: "新值" },
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).updateProfile(Number(args.type), String(args.value)), "robot.updateProfile"),
  },
  {
    name: "set_robot_online",
    description: "设置机器人在线状态（在线状态需要周期性上报，间隔不超过 10 分钟）",
    danger: "write",
    params: [
      { name: "platform", type: "number", description: "平台类型" },
      { name: "isOnline", type: "boolean", description: "是否在线" },
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).setOnline(Number(args.platform), Boolean(args.isOnline)), "robot.setOnline"),
  },
  {
    name: "create_group",
    description: "创建群组",
    danger: "write",
    params: [
      {
        name: "groupInfo",
        type: "object",
        description: "群信息",
        fields: [
          { name: "name", type: "string", description: "群名" },
          { name: "portrait", type: "string", optional: true, description: "群头像" },
          { name: "type", type: "number", optional: true, description: "群类型" },
          { name: "extra", type: "string", optional: true, description: "群 extra" },
        ],
      },
      {
        name: "members",
        type: "array",
        optional: true,
        description: "初始成员列表",
        itemFields: [
          { name: "member_id", type: "string", description: "成员用户 ID" },
          { name: "type", type: "number", optional: true, description: "成员类型" },
          { name: "alias", type: "string", optional: true, description: "群昵称" },
        ],
      },
      { name: "memberExtra", type: "string", optional: true, description: "成员扩展信息" },
      toLinesParam(),
      notifyMessageParam(),
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).createGroup(
          asObject(args.groupInfo, "groupInfo"),
          args.members ?? [],
          args.memberExtra ?? null,
          args.toLines ?? null,
          args.notifyMessage ?? null
        ),
        "robot.createGroup"
      ),
  },
  {
    name: "get_group_info",
    description: "获取群组信息",
    danger: "read",
    params: [{ name: "groupId", type: "string", description: "群组 ID" }],
    handler: async (args, ctx) => unwrapApiResult(await getRobot(ctx).getGroupInfo(String(args.groupId)), "robot.getGroupInfo"),
  },
  {
    name: "dismiss_group",
    description: "解散群组",
    danger: "destructive",
    params: [{ name: "groupId", type: "string", description: "群组 ID" }, toLinesParam(), notifyMessageParam()],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).dismissGroup(String(args.groupId), args.toLines ?? null, args.notifyMessage ?? null),
        "robot.dismissGroup"
      ),
  },
  {
    name: "transfer_group",
    description: "转让群组",
    danger: "destructive",
    params: [
      { name: "groupId", type: "string", description: "群组 ID" },
      { name: "newOwner", type: "string", description: "新群主用户 ID" },
      toLinesParam(),
      notifyMessageParam(),
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).transferGroup(
          String(args.groupId),
          String(args.newOwner),
          args.toLines ?? null,
          args.notifyMessage ?? null
        ),
        "robot.transferGroup"
      ),
  },
  {
    name: "modify_group_info",
    description: "修改群组信息",
    danger: "write",
    params: [
      { name: "groupId", type: "string", description: "群组 ID" },
      {
        name: "type",
        type: "number",
        description: "修改类型: 0-群名, 1-群头像, 2-群extra, 3-群禁言, 4-加入权限, 5-私聊, 6-可搜索",
      },
      { name: "value", type: "string", description: "新值" },
      toLinesParam(),
      notifyMessageParam(),
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).modifyGroupInfo(
          String(args.groupId),
          Number(args.type),
          String(args.value),
          args.toLines ?? null,
          args.notifyMessage ?? null
        ),
        "robot.modifyGroupInfo"
      ),
  },
  {
    name: "get_group_members",
    description: "获取群组成员列表",
    danger: "read",
    params: [{ name: "groupId", type: "string", description: "群组 ID" }],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).getGroupMembers(String(args.groupId)), "robot.getGroupMembers"),
  },
  {
    name: "get_group_member",
    description: "获取群组成员信息",
    danger: "read",
    params: [
      { name: "groupId", type: "string", description: "群组 ID" },
      { name: "memberId", type: "string", description: "成员用户 ID" },
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).getGroupMember(String(args.groupId), String(args.memberId)), "robot.getGroupMember"),
  },
  {
    name: "add_group_members",
    description: "添加群组成员",
    danger: "write",
    params: [
      { name: "groupId", type: "string", description: "群组 ID" },
      {
        name: "members",
        type: "array",
        description: "成员列表",
        itemFields: [
          { name: "member_id", type: "string", description: "成员用户 ID" },
          { name: "type", type: "number", optional: true, description: "成员类型" },
          { name: "alias", type: "string", optional: true, description: "群昵称" },
        ],
      },
      { name: "memberExtra", type: "string", optional: true, description: "成员扩展信息" },
      toLinesParam(),
      notifyMessageParam(),
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).addGroupMembers(
          String(args.groupId),
          args.members,
          args.memberExtra ?? null,
          args.toLines ?? null,
          args.notifyMessage ?? null
        ),
        "robot.addGroupMembers"
      ),
  },
  {
    name: "set_group_manager",
    description: "设置/取消群组管理员",
    danger: "write",
    params: [
      { name: "groupId", type: "string", description: "群组 ID" },
      { name: "memberIds", type: "array", itemType: "string", description: "成员 ID 列表" },
      { name: "isManager", type: "boolean", description: "true-设为管理员, false-取消" },
      toLinesParam(),
      notifyMessageParam(),
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).setGroupManager(
          String(args.groupId),
          args.memberIds,
          Boolean(args.isManager),
          args.toLines ?? null,
          args.notifyMessage ?? null
        ),
        "robot.setGroupManager"
      ),
  },
  {
    name: "mute_group_member",
    description: "禁言/取消禁言群组成员",
    danger: "write",
    params: [
      { name: "groupId", type: "string", description: "群组 ID" },
      { name: "memberIds", type: "array", itemType: "string", description: "成员 ID 列表" },
      { name: "isMute", type: "boolean", description: "true-禁言, false-取消禁言" },
      toLinesParam(),
      notifyMessageParam(),
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).muteGroupMember(
          String(args.groupId),
          args.memberIds,
          Boolean(args.isMute),
          args.toLines ?? null,
          args.notifyMessage ?? null
        ),
        "robot.muteGroupMember"
      ),
  },
  {
    name: "allow_group_member",
    description: "设置/取消群组成员发言权限",
    danger: "write",
    params: [
      { name: "groupId", type: "string", description: "群组 ID" },
      { name: "memberIds", type: "array", itemType: "string", description: "成员 ID 列表" },
      { name: "isAllow", type: "boolean", description: "true-允许发言, false-禁止发言" },
      toLinesParam(),
      notifyMessageParam(),
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).allowGroupMember(
          String(args.groupId),
          args.memberIds,
          Boolean(args.isAllow),
          args.toLines ?? null,
          args.notifyMessage ?? null
        ),
        "robot.allowGroupMember"
      ),
  },
  {
    name: "kickoff_group_members",
    description: "踢出群组成员",
    danger: "destructive",
    params: [
      { name: "groupId", type: "string", description: "群组 ID" },
      { name: "memberIds", type: "array", itemType: "string", description: "要踢出的成员 ID 列表" },
      toLinesParam(),
      notifyMessageParam(),
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).kickoffGroupMembers(
          String(args.groupId),
          args.memberIds,
          args.toLines ?? null,
          args.notifyMessage ?? null
        ),
        "robot.kickoffGroupMembers"
      ),
  },
  {
    name: "quit_group",
    description: "机器人退出群组",
    danger: "destructive",
    params: [{ name: "groupId", type: "string", description: "群组 ID" }, toLinesParam(), notifyMessageParam()],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).quitGroup(String(args.groupId), args.toLines ?? null, args.notifyMessage ?? null),
        "robot.quitGroup"
      ),
  },
  {
    name: "set_group_member_alias",
    description: "设置群组成员别名",
    danger: "write",
    params: [
      { name: "groupId", type: "string", description: "群组 ID" },
      { name: "memberId", type: "string", description: "成员用户 ID" },
      { name: "alias", type: "string", description: "别名" },
      toLinesParam(),
      notifyMessageParam(),
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).setGroupMemberAlias(
          String(args.groupId),
          String(args.memberId),
          String(args.alias),
          args.toLines ?? null,
          args.notifyMessage ?? null
        ),
        "robot.setGroupMemberAlias"
      ),
  },
  {
    name: "set_group_member_extra",
    description: "设置群组成员扩展信息",
    danger: "write",
    params: [
      { name: "groupId", type: "string", description: "群组 ID" },
      { name: "memberId", type: "string", description: "成员用户 ID" },
      { name: "extra", type: "string", description: "扩展信息" },
      toLinesParam(),
      notifyMessageParam(),
    ],
    handler: async (args, ctx) =>
      unwrapApiResult(
        await getRobot(ctx).setGroupMemberExtra(
          String(args.groupId),
          String(args.memberId),
          String(args.extra),
          args.toLines ?? null,
          args.notifyMessage ?? null
        ),
        "robot.setGroupMemberExtra"
      ),
  },
  {
    name: "upload_file",
    description: "上传本机文件到 IM 服务器，返回可用的下载地址",
    danger: "write",
    params: [
      { name: "filePath", type: "string", description: "MCP 服务端本机文件路径" },
      { name: "mediaType", type: "number", optional: true, description: "媒体类型: 1-图片, 2-音频, 3-视频, 4-文件，默认 4" },
      { name: "contentType", type: "string", optional: true, description: "Content-Type，默认按扩展名推断" },
    ],
    handler: async (args, ctx) => {
      const uploaded = unwrapApiResult(
        await getRobot(ctx).uploadFile(String(args.filePath), Number(args.mediaType ?? 4), args.contentType),
        "robot.uploadFile"
      );
      return { url: uploaded };
    },
  },
  {
    name: "get_message",
    description: "获取单条消息（机器人只能获取自己参与会话中的消息）",
    danger: "read",
    params: [messageUidParam()],
    handler: async (args, ctx) =>
      unwrapApiResult(await getRobot(ctx).getMessage(String(args.messageUid)), "robot.getMessage"),
  },
  {
    name: "get_messages",
    description: "按用户和会话分页获取消息（仅专业版支持）",
    danger: "read",
    params: [
      ...conversationParams(),
      { name: "userId", type: "string", optional: true, description: "机器人 ID 或 owner 用户 ID，默认机器人 ID" },
      { name: "contentTypes", type: "array", itemType: "number", optional: true, description: "消息内容类型过滤" },
      { name: "beforeUid", type: "string", optional: true, description: "分页游标消息 UID，默认 0" },
      { name: "count", type: "number", optional: true, description: "每页数量，默认 20，最大 1000" },
      { name: "newMsg", type: "boolean", optional: true, description: "true-获取游标之后的消息，默认 false" },
    ],
    handler: async (args, ctx) => {
      assertConversation(args);
      const robot = getRobot(ctx);
      return unwrapApiResult(
        await robot.getMessages(
          args.userId || getRobotId(ctx),
          conversationFromArgs(args),
          args.contentTypes ?? null,
          args.beforeUid ?? "0",
          Number(args.count ?? 20),
          Boolean(args.newMsg)
        ),
        "robot.getMessages"
      );
    },
  },
  {
    name: "update_conversation_user_setting",
    description: "设置会话级用户设置（机器人 API；scope=31 的 Agent 状态也可用 agent_update_state）",
    danger: "write",
    params: [
      ...conversationParams(),
      { name: "type", type: "number", description: "设置类型" },
      { name: "value", type: "string", description: "设置值（JSON 字符串）" },
    ],
    handler: async (args, ctx) => {
      assertConversation(args);
      return unwrapApiResult(
        await getRobot(ctx).updateConversationUserSetting(conversationFromArgs(args), Number(args.type), String(args.value)),
        "robot.updateConversationUserSetting"
      );
    },
  },

  // ==================== Agent Interaction Protocol（200-209 / scope=31） ====================
  {
    name: "agent_send_question",
    description: "发送 Agent 提问卡片（消息类型 200），返回 messageUid 和 qid",
    danger: "write",
    params: [
      ...conversationParams(),
      questionsParam(),
      { name: "qid", type: "string", optional: true, description: "一次性问题 ID，不传自动生成" },
      { name: "state", type: "string", optional: true, enum: ["pending", "answered", "expired"], description: "卡片状态，默认 pending" },
      agentRefParam(),
      extraParam(),
    ],
    handler: async (args, ctx) => {
      assertConversation(args);
      const content = makeQuestionContent({
        qid: args.qid,
        questions: args.questions,
        state: args.state,
        agent: args.agent as AgentRef | undefined,
      });
      const payload = buildAgentPayload(AGENT_MESSAGE_TYPE.question, content, { extra: args.extra });
      const result: any = await sendPayload(getRobot(ctx), ctx, conversationFromArgs(args), payload);
      return { messageUid: messageUidOf(result), type: AGENT_MESSAGE_TYPE.question, qid: content.qid, state: content.state, content };
    },
  },
  {
    name: "agent_update_question",
    description: "原地更新 Agent 提问卡片状态（自动读取原消息内容后 updateMessage）",
    danger: "write",
    params: [
      messageUidParam(),
      { name: "state", type: "string", enum: ["pending", "answered", "expired"], description: "新状态" },
      { ...questionsParam(), optional: true, description: "可选：替换问题列表" },
      agentRefParam(),
    ],
    handler: async (args, ctx) => {
      const robot = getRobot(ctx);
      const existing = await fetchMessagePayload(robot, String(args.messageUid));
      const content = parseAgentContent(existing);
      content.state = String(args.state);
      if (args.questions !== undefined) content.questions = args.questions;
      if (args.agent !== undefined) content.agent = args.agent;
      return updateAgentCard(robot, String(args.messageUid), AGENT_MESSAGE_TYPE.question, content);
    },
  },
  {
    name: "agent_send_approval",
    description: "发送 Agent 工具审批卡片（消息类型 202），返回 messageUid 和 aid",
    danger: "write",
    params: [
      ...conversationParams(),
      { name: "toolName", type: "string", description: "待审批工具名" },
      { name: "reason", type: "string", optional: true, description: "审批原因/说明" },
      { name: "aid", type: "string", optional: true, description: "一次性审批 ID，不传自动生成" },
      { name: "state", type: "string", optional: true, enum: ["pending", "approved", "rejected", "expired"], description: "卡片状态，默认 pending" },
      agentRefParam(),
      extraParam(),
    ],
    handler: async (args, ctx) => {
      assertConversation(args);
      const content = makeApprovalContent({
        aid: args.aid,
        toolName: String(args.toolName),
        reason: args.reason,
        state: args.state,
        agent: args.agent as AgentRef | undefined,
      });
      const payload = buildAgentPayload(AGENT_MESSAGE_TYPE.approval, content, { extra: args.extra });
      const result: any = await sendPayload(getRobot(ctx), ctx, conversationFromArgs(args), payload);
      return { messageUid: messageUidOf(result), type: AGENT_MESSAGE_TYPE.approval, aid: content.aid, state: content.state, content };
    },
  },
  {
    name: "agent_update_approval",
    description: "原地更新 Agent 工具审批卡片状态（approved/rejected/expired）",
    danger: "write",
    params: [
      messageUidParam(),
      { name: "state", type: "string", enum: ["pending", "approved", "rejected", "expired"], description: "新状态" },
      { name: "toolName", type: "string", optional: true, description: "可选：更新工具名" },
      { name: "reason", type: "string", optional: true, description: "可选：更新原因" },
      agentRefParam(),
    ],
    handler: async (args, ctx) => {
      const robot = getRobot(ctx);
      const existing = await fetchMessagePayload(robot, String(args.messageUid));
      const content = parseAgentContent(existing);
      content.state = String(args.state);
      if (args.toolName !== undefined) content.toolName = args.toolName;
      if (args.reason !== undefined) content.reason = args.reason;
      if (args.agent !== undefined) content.agent = args.agent;
      return updateAgentCard(robot, String(args.messageUid), AGENT_MESSAGE_TYPE.approval, content);
    },
  },
  {
    name: "agent_send_goal",
    description: "发送 Agent 目标进度卡片（消息类型 206，ver:2）",
    danger: "write",
    params: [
      ...conversationParams(),
      { name: "title", type: "string", description: "目标标题" },
      { name: "gid", type: "string", optional: true, description: "目标 ID，不传自动生成" },
      { name: "state", type: "string", optional: true, enum: ["active", "paused", "blocked", "complete", "cancelled"], description: "目标状态，默认 active" },
      { name: "stage", type: "string", optional: true, description: "当前阶段自由文本" },
      { name: "progress", type: "number", optional: true, description: "进度 0-100", min: 0, max: 100 },
      milestonesParam(),
      { name: "updatedAt", type: "number", optional: true, description: "更新时间（Unix ms）" },
      { name: "roundsStarted", type: "number", optional: true, description: "已开始轮次（v1 兼容字段）" },
      agentRefParam(),
      extraParam(),
    ],
    handler: async (args, ctx) => {
      assertConversation(args);
      const content = makeGoalContent({
        gid: args.gid,
        title: String(args.title),
        state: args.state,
        stage: args.stage,
        progress: args.progress,
        milestones: args.milestones,
        updatedAt: args.updatedAt,
        roundsStarted: args.roundsStarted,
        agent: args.agent as AgentRef | undefined,
      });
      const payload = buildAgentPayload(AGENT_MESSAGE_TYPE.goal, content, { extra: args.extra });
      const result: any = await sendPayload(getRobot(ctx), ctx, conversationFromArgs(args), payload);
      return { messageUid: messageUidOf(result), type: AGENT_MESSAGE_TYPE.goal, gid: content.gid, state: content.state, content };
    },
  },
  {
    name: "agent_update_goal",
    description: "原地更新 Agent 目标进度卡片（自动读取原消息内容后 updateMessage）",
    danger: "write",
    params: [
      messageUidParam(),
      { name: "title", type: "string", optional: true, description: "目标标题" },
      { name: "state", type: "string", optional: true, enum: ["active", "paused", "blocked", "complete", "cancelled"], description: "目标状态" },
      { name: "stage", type: "string", optional: true, description: "当前阶段" },
      { name: "progress", type: "number", optional: true, description: "进度 0-100", min: 0, max: 100 },
      milestonesParam(),
      { name: "updatedAt", type: "number", optional: true, description: "更新时间（Unix ms）" },
      { name: "roundsStarted", type: "number", optional: true, description: "已开始轮次" },
      agentRefParam(),
    ],
    handler: async (args, ctx) => {
      const robot = getRobot(ctx);
      const existing = await fetchMessagePayload(robot, String(args.messageUid));
      const content = parseAgentContent(existing);
      content.ver = 2;
      if (args.title !== undefined) {
        content.title = args.title;
        content.objective = args.title;
      }
      if (args.state !== undefined) {
        content.state = args.state;
        content.phase = args.state;
      }
      if (args.stage !== undefined) content.stage = args.stage;
      if (args.progress !== undefined) content.progress = args.progress;
      if (args.milestones !== undefined) content.milestones = args.milestones;
      if (args.roundsStarted !== undefined) content.roundsStarted = args.roundsStarted;
      if (args.agent !== undefined) content.agent = args.agent;
      content.updatedAt = args.updatedAt ?? Date.now();
      return updateAgentCard(robot, String(args.messageUid), AGENT_MESSAGE_TYPE.goal, content);
    },
  },
  {
    name: "agent_send_task_progress",
    description: "发送 Agent 任务进度卡片（消息类型 208，ver:2）",
    danger: "write",
    params: [
      ...conversationParams(),
      tasksParam(),
      { name: "flowId", type: "string", optional: true, description: "运行实例 ID，不传自动生成" },
      { name: "updatedAt", type: "number", optional: true, description: "更新时间（Unix ms）" },
      agentRefParam(),
      extraParam(),
    ],
    handler: async (args, ctx) => {
      assertConversation(args);
      const content = makeTaskProgressContent({
        flowId: args.flowId,
        tasks: args.tasks,
        updatedAt: args.updatedAt,
        agent: args.agent as AgentRef | undefined,
      });
      const payload = buildAgentPayload(AGENT_MESSAGE_TYPE.taskProgress, content, { extra: args.extra });
      const result: any = await sendPayload(getRobot(ctx), ctx, conversationFromArgs(args), payload);
      return { messageUid: messageUidOf(result), type: AGENT_MESSAGE_TYPE.taskProgress, flowId: content.flowId, content };
    },
  },
  {
    name: "agent_update_task_progress",
    description: "原地更新 Agent 任务进度卡片（自动读取原消息内容后 updateMessage）",
    danger: "write",
    params: [
      messageUidParam(),
      { ...tasksParam(), optional: true, description: "替换任务列表" },
      { name: "flowId", type: "string", optional: true, description: "运行实例 ID" },
      { name: "updatedAt", type: "number", optional: true, description: "更新时间（Unix ms）" },
      agentRefParam(),
    ],
    handler: async (args, ctx) => {
      const robot = getRobot(ctx);
      const existing = await fetchMessagePayload(robot, String(args.messageUid));
      const content = parseAgentContent(existing);
      content.ver = 2;
      if (args.tasks !== undefined) content.tasks = args.tasks;
      if (args.flowId !== undefined) content.flowId = args.flowId;
      if (args.agent !== undefined) content.agent = args.agent;
      content.updatedAt = args.updatedAt ?? Date.now();
      return updateAgentCard(robot, String(args.messageUid), AGENT_MESSAGE_TYPE.taskProgress, content);
    },
  },
  {
    name: "agent_send_command_result",
    description: "发送 Agent 指令应答（消息类型 209，透明消息，不落库）",
    danger: "write",
    params: [
      ...conversationParams(),
      { name: "op", type: "string", description: "指令 op，例如 dirs" },
      { name: "seq", type: "number", description: "对应指令的 seq" },
      { name: "robotId", type: "string", optional: true, description: "机器人 ID，默认当前机器人" },
      { name: "cwd", type: "string", optional: true, description: "当前工作目录" },
      { name: "root", type: "string", optional: true, description: "根目录" },
      { name: "dirs", type: "array", itemType: "string", optional: true, description: "目录名列表" },
      { name: "total", type: "number", optional: true, description: "目录总数" },
      { name: "truncated", type: "boolean", optional: true, description: "是否截断" },
      extraParam(),
    ],
    handler: async (args, ctx) => {
      assertConversation(args);
      const content = makeCommandResultContent({
        op: String(args.op),
        seq: Number(args.seq),
        robotId: args.robotId || getRobotId(ctx),
        cwd: args.cwd,
        root: args.root,
        dirs: args.dirs,
        total: args.total,
        truncated: args.truncated,
      });
      const payload = buildAgentPayload(AGENT_MESSAGE_TYPE.commandResult, content, { extra: args.extra });
      const result: any = await sendPayload(getRobot(ctx), ctx, conversationFromArgs(args), payload);
      return { messageUid: messageUidOf(result), type: AGENT_MESSAGE_TYPE.commandResult, content };
    },
  },
  {
    name: "agent_update_state",
    description:
      "写入 Agent 会话状态（robot API scope=31）。kind: runtime=type1, metrics=type2, panel=type3, presence=type4",
    danger: "write",
    params: [
      ...conversationParams(),
      {
        name: "kind",
        type: "string",
        enum: ["runtime", "metrics", "panel", "presence"],
        description: "runtime=type1, metrics=type2, panel=type3, presence=type4",
      },
      { name: "value", type: "json", description: "状态对象（也接受 JSON 字符串）" },
    ],
    handler: async (args, ctx) => {
      assertConversation(args);
      const kindToType: Record<string, number> = { runtime: 1, metrics: 2, panel: 3, presence: 4 };
      const type = kindToType[String(args.kind)];
      if (!type) throw new AppError(`未知 Agent 状态类型: ${args.kind}`, { code: "INVALID_ARGUMENT" });
      const value = typeof args.value === "string" ? args.value : JSON.stringify(asObject(args.value, "value"));
      return unwrapApiResult(
        await getRobot(ctx).updateConversationUserSetting(conversationFromArgs(args), 31, value),
        "robot.updateConversationUserSetting(scope=31)"
      );
    },
  },
];

function generatedRobotTools(): ToolDefinition[] {
  return ROBOT_API_CATALOG.filter((spec) => !CURATED_ROBOT_METHODS.has(spec.method)).map((spec) => ({
    name: spec.name,
    title: spec.description,
    module: spec.module,
    method: spec.method,
    description: `${dangerBanner(spec.danger)}${spec.description}`,
    params: spec.params,
    danger: spec.danger,
    handler: async (args, ctx) => {
      const robot = getRobot(ctx);
      const positional = spec.params.map((param) => args[param.name]);
      const raw = await robot[spec.method](...positional);
      return unwrapApiResult(raw, `robot.${spec.method}`);
    },
  }));
}

export function createRobotTools(): ToolDefinition[] {
  return [...CURATED_TOOLS, ...generatedRobotTools()];
}

export function createRobotServiceForConfig(config: {
  baseUrl: string;
  robotId: string;
  robotSecret: string;
  timeoutMs: number;
}): any {
  return new RobotService(config.baseUrl, config.robotId, config.robotSecret, config.timeoutMs);
}
