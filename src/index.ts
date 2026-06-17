#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import RobotService from "@wildfirechat/server-sdk/src/robotService.js";
import { z } from "zod";
import fs from "fs";
import path from "path";
import os from "os";
import sharp from "sharp";
import http from "http";
import crypto from "crypto";

// ========== 配置 ==========

const IM_SERVER_URL = process.env.WF_IM_SERVER_URL || "http://localhost";
const MCP_PORT = process.env.WF_MCP_PORT ? parseInt(process.env.WF_MCP_PORT, 10) : 0;
const LOG_LEVEL = (process.env.WF_MCP_LOG_LEVEL || "info").toLowerCase();

const LOG_LEVELS: Record<string, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const CURRENT_LOG_LEVEL = LOG_LEVELS[LOG_LEVEL] ?? LOG_LEVELS.info;

function log(level: "debug" | "info" | "warn" | "error", message: string, ...args: any[]) {
  if (LOG_LEVELS[level] < CURRENT_LOG_LEVEL) return;
  const timestamp = new Date().toISOString();
  const prefix = `[${timestamp}] [${level.toUpperCase()}] [wf-robot-mcp]`;
  if (args.length > 0) {
    console.error(prefix, message, ...args);
  } else {
    console.error(prefix, message);
  }
}

function logDebug(message: string, ...args: any[]) { log("debug", message, ...args); }
function logInfo(message: string, ...args: any[]) { log("info", message, ...args); }
function logWarn(message: string, ...args: any[]) { log("warn", message, ...args); }
function logError(message: string, ...args: any[]) { log("error", message, ...args); }

/** 截断对象/字符串，避免日志过大 */
function truncate(value: any, maxLength = 2000): string {
  const str = typeof value === "string" ? value : JSON.stringify(value);
  if (str.length <= maxLength) return str;
  return str.substring(0, maxLength) + `... (共 ${str.length} 字符)`;
}

// ========== 工具函数 ==========

/**
 * 创建 RobotService 实例
 */
function createRobotService(robotId: string, robotSecret: string): any {
  return new RobotService(IM_SERVER_URL, robotId, robotSecret);
}

/**
 * 通用工具处理函数：包装 RobotService 方法调用
 */
async function handleToolCall<T>(
  robotId: string,
  robotSecret: string,
  action: (service: any) => Promise<T>
) {
  try {
    const service = createRobotService(robotId, robotSecret);
    const result = await action(service);
    return {
      content: [{ type: "text" as const, text: result === undefined ? "undefined" : JSON.stringify(result) }],
    };
  } catch (error: any) {
    return {
      content: [{ type: "text" as const, text: `错误: ${error.message || error}` }],
      isError: true,
    };
  }
}

/**
 * 注册一个 MCP 工具（简化类型）
 */
function registerTool(
  server: McpServer,
  name: string,
  description: string,
  inputSchema: Record<string, any>,
  cb: (args: Record<string, any>, extra: any) => any
) {
  (server as any).registerTool(name, {
    description,
    inputSchema,
  }, cb);
}

// ========== 图片工具函数 ==========

/**
 * 从 URL 下载文件到临时目录，返回临时文件路径
 */
async function downloadToTempFile(url: string): Promise<string> {
  const resp = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!resp.ok) throw new Error(`下载失败，HTTP ${resp.status}`);
  const buffer = Buffer.from(await resp.arrayBuffer());
  const urlPath = new URL(url).pathname;
  const ext = path.extname(urlPath) || ".tmp";
  const tmpPath = path.join(os.tmpdir(), `wf_dl_${Date.now()}${ext}`);
  fs.writeFileSync(tmpPath, buffer);
  return tmpPath;
}

/**
 * 生成图片缩略图 (200x200 JPEG base64)，返回缩略图数据、宽度、高度
 */
async function generateImageThumbnail(filePath: string): Promise<{
  base64: string;
  width: number;
  height: number;
}> {
  const img = sharp(filePath);
  const meta = await img.metadata();
  const thumb = await img
    .resize(200, 200, { fit: "outside" })
    .jpeg({ quality: 30 })
    .toBuffer();
  return {
    base64: thumb.toString("base64"),
    width: meta.width || 0,
    height: meta.height || 0,
  };
}

// ==================== 多会话支持 ====================

/**
 * 创建并注册所有工具的 MCP Server 实例
 */
function createMcpServer() {
  const server = new McpServer({
    name: "wf-robot-mcp-server",
    version: "1.0.0",
  });

  // 注册所有 34 个工具
  registerTool(server, "send_message", "发送消息", {
    robotId: z.string().describe("机器人ID"),
    robotSecret: z.string().describe("机器人密钥"),
    sender: z.string().describe("发送者用户ID"),
    conversation_type: z.number().int().describe("会话类型: 0-单聊, 1-群聊, 2-聊天室, 3-频道, 4-客服"),
    conversation_target: z.string().describe("会话目标ID（用户ID/群组ID/聊天室ID/频道ID）"),
    conversation_line: z.number().int().default(0).describe("会话线路"),
    payload: z.string().describe("消息内容（JSON字符串），例如: {\"type\":1,\"searchableContent\":\"hello\"}"),
  }, async (args, _extra) => {
    return handleToolCall(args.robotId, args.robotSecret, async (service) => {
      const conversation = {
        type: args.conversation_type,
        target: args.conversation_target,
        line: args.conversation_line,
      };
      const payload = typeof args.payload === "string" ? JSON.parse(args.payload) : args.payload;
      return service.sendMessage(args.sender, conversation, payload);
    });
  });

  registerTool(server, "send_message_with_options", "发送消息（可指定接收用户）", {
    robotId: z.string().describe("机器人ID"),
    robotSecret: z.string().describe("机器人密钥"),
    sender: z.string().describe("发送者用户ID"),
    conversation_type: z.number().int().describe("会话类型: 0-单聊, 1-群聊, 2-聊天室, 3-频道, 4-客服"),
    conversation_target: z.string().describe("会话目标ID"),
    conversation_line: z.number().int().default(0).describe("会话线路"),
    payload: z.string().describe("消息内容（JSON字符串）"),
    to_users: z.string().optional().describe("指定接收用户ID列表（JSON数组，如 [\"uid1\",\"uid2\"]）"),
  }, async (args, _extra) => {
    return handleToolCall(args.robotId, args.robotSecret, async (service) => {
      const conversation = {
        type: args.conversation_type,
        target: args.conversation_target,
        line: args.conversation_line,
      };
      const payload = typeof args.payload === "string" ? JSON.parse(args.payload) : args.payload;
      const toUsers = args.to_users ? JSON.parse(args.to_users) : undefined;
      return service.sendMessageWithOptions(args.sender, conversation, payload, toUsers);
    });
  });

  registerTool(server, "reply_message", "回复消息", {
    robotId: z.string().describe("机器人ID"),
    robotSecret: z.string().describe("机器人密钥"),
    messageUid: z.number().describe("消息UID"),
    only2Sender: z.boolean().default(false).describe("是否只回复给发送者"),
    payload: z.string().describe("消息内容（JSON字符串）"),
  }, async (args, _extra) => {
    return handleToolCall(args.robotId, args.robotSecret, async (service) => {
      const payload = typeof args.payload === "string" ? JSON.parse(args.payload) : args.payload;
      return service.replyMessage(args.messageUid, payload, args.only2Sender);
    });
  });

  registerTool(server, "recall_message", "撤回消息", {
    robotId: z.string().describe("机器人ID"),
    robotSecret: z.string().describe("机器人密钥"),
    messageUid: z.number().describe("消息UID"),
  }, async (args, _extra) => {
    return handleToolCall(args.robotId, args.robotSecret, (service) =>
      service.recallMessage(args.messageUid)
    );
  });

  registerTool(server, "update_message", "更新消息内容", {
    robotId: z.string().describe("机器人ID"),
    robotSecret: z.string().describe("机器人密钥"),
    messageUid: z.number().describe("消息UID"),
    payload: z.string().describe("新的消息内容（JSON字符串）"),
  }, async (args, _extra) => {
    return handleToolCall(args.robotId, args.robotSecret, async (service) => {
      const payload = typeof args.payload === "string" ? JSON.parse(args.payload) : args.payload;
      return service.updateMessage(args.messageUid, payload);
    });
  });

  // ==================== 便捷消息工具 ====================

  registerTool(server, "send_text_message", "发送文本消息（便捷接口，自动构造文本消息 payload）", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  sender: z.string().describe("发送者用户ID"),
  conversation_type: z.number().int().describe("会话类型: 0-单聊, 1-群聊, 2-聊天室, 3-频道, 4-客服"),
  conversation_target: z.string().describe("会话目标ID"),
  conversation_line: z.number().int().default(0).describe("会话线路"),
  text: z.string().describe("文本消息内容"),
  }, async (args, _extra) => {
  const payload = { type: 1, searchableContent: args.text };
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.sendMessage(args.sender, { type: args.conversation_type, target: args.conversation_target, line: args.conversation_line }, payload)
  );
  });

  registerTool(server, "send_image_message", "发送图片消息（支持MCP服务端本地文件或网络图片URL，自动生成缩略图并上传；远程部署时请用imageUrl）", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  sender: z.string().describe("发送者用户ID"),
  conversation_type: z.number().int().describe("会话类型: 0-单聊, 1-群聊, 2-聊天室, 3-频道, 4-客服"),
  conversation_target: z.string().describe("会话目标ID"),
  conversation_line: z.number().int().default(0).describe("会话线路"),
  filePath: z.string().optional().describe("MCP服务端本地图片路径，如 /path/to/image.png（与 imageUrl 二选一）；远程部署时不可用"),
  imageUrl: z.string().optional().describe("网络图片 URL（与 filePath 二选一）；远程部署时请使用此参数"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, async (service) => {
    const conversation = {
      type: args.conversation_type,
      target: args.conversation_target,
      line: args.conversation_line,
    };

    // 确定图片来源
    let sourcePath: string;
    let cleanup = false;
    if (args.filePath) {
      sourcePath = args.filePath;
    } else if (args.imageUrl) {
      sourcePath = await downloadToTempFile(args.imageUrl);
      cleanup = true;
    } else {
      throw new Error("必须提供 filePath（本地图片）或 imageUrl（网络图片）");
    }

    try {
      // 生成缩略图
      const thumb = await generateImageThumbnail(sourcePath);

      // 上传原图
      const uploadResult = await service.uploadFile(sourcePath, 1);
      if (!uploadResult.isSuccess()) {
        throw new Error(`图片上传失败: ${uploadResult.msg}`);
      }
      const downloadUrl = uploadResult.result;

      // 发送图片消息
      const payload = {
        type: 3,
        searchableContent: path.basename(sourcePath),
        mediaType: 1,
        remoteMediaUrl: downloadUrl,
        binaryContent: thumb.base64,
        content: JSON.stringify({ w: thumb.width, h: thumb.height }),
      };
      return service.sendMessage(args.sender, conversation, payload);
    } finally {
      if (cleanup) fs.unlinkSync(sourcePath);
    }
  });
  });

  registerTool(server, "send_file_message", "发送文件消息（MCP服务端本地文件自动上传，网络链接直接发送）", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  sender: z.string().describe("发送者用户ID"),
  conversation_type: z.number().int().describe("会话类型: 0-单聊, 1-群聊, 2-聊天室, 3-频道, 4-客服"),
  conversation_target: z.string().describe("会话目标ID"),
  conversation_line: z.number().int().default(0).describe("会话线路"),
  filePath: z.string().optional().describe("MCP服务端本地文件路径，上传后发送（与 fileUrl 二选一）；远程部署时不可用"),
  fileUrl: z.string().optional().describe("文件网络链接，直接发送（与 filePath 二选一）；远程部署时请使用此参数"),
  fileName: z.string().optional().describe("文件名（fileUrl 模式下必填）"),
  fileSize: z.number().optional().describe("文件大小（字节，fileUrl 模式下可填）"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, async (service) => {
    const conversation = {
      type: args.conversation_type,
      target: args.conversation_target,
      line: args.conversation_line,
    };

    if (args.filePath) {
      // 本地文件：上传后再发送
      const stats = fs.statSync(args.filePath);
      const name = args.fileName || path.basename(args.filePath);
      const uploadResult = await service.uploadFile(args.filePath, 4);
      if (!uploadResult.isSuccess()) {
        throw new Error(`文件上传失败: ${uploadResult.msg}`);
      }
      const downloadUrl = uploadResult.result;
      const payload = {
        type: 5,
        searchableContent: name,
        mediaType: 4,
        remoteMediaUrl: downloadUrl,
        content: String(stats.size),
      };
      return service.sendMessage(args.sender, conversation, payload);
    } else if (args.fileUrl) {
      // 网络链接：直接发送
      if (!args.fileName) throw new Error("fileUrl 模式下 fileName 为必填");
      const payload = {
        type: 5,
        searchableContent: args.fileName,
        mediaType: 4,
        remoteMediaUrl: args.fileUrl,
        content: String(args.fileSize || 0),
      };
      return service.sendMessage(args.sender, conversation, payload);
    } else {
      throw new Error("必须提供 filePath（本地文件）或 fileUrl（网络链接）");
    }
  });
  });

  registerTool(server, "send_text_message_with_options", "发送文本消息（便捷接口，可指定接收用户）", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  sender: z.string().describe("发送者用户ID"),
  conversation_type: z.number().int().describe("会话类型: 0-单聊, 1-群聊, 2-聊天室, 3-频道, 4-客服"),
  conversation_target: z.string().describe("会话目标ID"),
  conversation_line: z.number().int().default(0).describe("会话线路"),
  text: z.string().describe("文本消息内容"),
  to_users: z.string().optional().describe("指定接收用户ID列表（JSON数组，如 [\"uid1\",\"uid2\"]）"),
  }, async (args, _extra) => {
  const payload = { type: 1, searchableContent: args.text };
  const toUsers = args.to_users ? JSON.parse(args.to_users) : undefined;
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.sendMessageWithOptions(args.sender, { type: args.conversation_type, target: args.conversation_target, line: args.conversation_line }, payload, toUsers)
  );
  });

  registerTool(server, "send_image_message_with_options", "发送图片消息（支持MCP服务端本地文件或网络图片URL，可指定接收用户，自动生成缩略图并上传；远程部署时请用imageUrl）", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  sender: z.string().describe("发送者用户ID"),
  conversation_type: z.number().int().describe("会话类型: 0-单聊, 1-群聊, 2-聊天室, 3-频道, 4-客服"),
  conversation_target: z.string().describe("会话目标ID"),
  conversation_line: z.number().int().default(0).describe("会话线路"),
  filePath: z.string().optional().describe("MCP服务端本地图片路径，如 /path/to/image.png（与 imageUrl 二选一）；远程部署时不可用"),
  imageUrl: z.string().optional().describe("网络图片 URL（与 filePath 二选一）；远程部署时请使用此参数"),
  to_users: z.string().optional().describe("指定接收用户ID列表（JSON数组，如 [\"uid1\",\"uid2\"]）"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, async (service) => {
    const conversation = {
      type: args.conversation_type,
      target: args.conversation_target,
      line: args.conversation_line,
    };
    const toUsers = args.to_users ? JSON.parse(args.to_users) : undefined;

    let sourcePath: string;
    let cleanup = false;
    if (args.filePath) {
      sourcePath = args.filePath;
    } else if (args.imageUrl) {
      sourcePath = await downloadToTempFile(args.imageUrl);
      cleanup = true;
    } else {
      throw new Error("必须提供 filePath（本地图片）或 imageUrl（网络图片）");
    }

    try {
      const thumb = await generateImageThumbnail(sourcePath);

      const uploadResult = await service.uploadFile(sourcePath, 1);
      if (!uploadResult.isSuccess()) {
        throw new Error(`图片上传失败: ${uploadResult.msg}`);
      }
      const downloadUrl = uploadResult.result;

      const payload = {
        type: 3,
        searchableContent: path.basename(sourcePath),
        mediaType: 1,
        remoteMediaUrl: downloadUrl,
        binaryContent: thumb.base64,
        content: JSON.stringify({ w: thumb.width, h: thumb.height }),
      };
      return service.sendMessageWithOptions(args.sender, conversation, payload, toUsers);
    } finally {
      if (cleanup) fs.unlinkSync(sourcePath);
    }
  });
  });

  registerTool(server, "send_file_message_with_options", "发送文件消息（MCP服务端本地文件自动上传，网络链接直接发送，可指定接收用户）", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  sender: z.string().describe("发送者用户ID"),
  conversation_type: z.number().int().describe("会话类型: 0-单聊, 1-群聊, 2-聊天室, 3-频道, 4-客服"),
  conversation_target: z.string().describe("会话目标ID"),
  conversation_line: z.number().int().default(0).describe("会话线路"),
  filePath: z.string().optional().describe("MCP服务端本地文件路径，上传后发送（与 fileUrl 二选一）；远程部署时不可用"),
  fileUrl: z.string().optional().describe("文件网络链接，直接发送（与 filePath 二选一）；远程部署时请使用此参数"),
  fileName: z.string().optional().describe("文件名（fileUrl 模式下必填）"),
  fileSize: z.number().optional().describe("文件大小（字节，fileUrl 模式下可填）"),
  to_users: z.string().optional().describe("指定接收用户ID列表（JSON数组，如 [\"uid1\",\"uid2\"]）"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, async (service) => {
    const conversation = {
      type: args.conversation_type,
      target: args.conversation_target,
      line: args.conversation_line,
    };
    const toUsers = args.to_users ? JSON.parse(args.to_users) : undefined;

    if (args.filePath) {
      const stats = fs.statSync(args.filePath);
      const name = args.fileName || path.basename(args.filePath);
      const uploadResult = await service.uploadFile(args.filePath, 4);
      if (!uploadResult.isSuccess()) {
        throw new Error(`文件上传失败: ${uploadResult.msg}`);
      }
      const downloadUrl = uploadResult.result;
      const payload = {
        type: 5,
        searchableContent: name,
        mediaType: 4,
        remoteMediaUrl: downloadUrl,
        content: String(stats.size),
      };
      return service.sendMessageWithOptions(args.sender, conversation, payload, toUsers);
    } else if (args.fileUrl) {
      if (!args.fileName) throw new Error("fileUrl 模式下 fileName 为必填");
      const payload = {
        type: 5,
        searchableContent: args.fileName,
        mediaType: 4,
        remoteMediaUrl: args.fileUrl,
        content: String(args.fileSize || 0),
      };
      return service.sendMessageWithOptions(args.sender, conversation, payload, toUsers);
    } else {
      throw new Error("必须提供 filePath（本地文件）或 fileUrl（网络链接）");
    }
  });
  });

  // ==================== 用户工具 ====================

  registerTool(server, "get_user_info", "获取用户信息", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  userId: z.string().describe("用户ID"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.getUserInfo(args.userId)
  );
  });

  registerTool(server, "get_user_info_by_mobile", "通过手机号获取用户信息", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  mobile: z.string().describe("手机号"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.getUserInfoByMobile(args.mobile)
  );
  });

  registerTool(server, "get_user_info_by_name", "通过用户名获取用户信息", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  userName: z.string().describe("用户名"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.getUserInfoByName(args.userName)
  );
  });

  registerTool(server, "get_owner_friend_list", "获取机器人 owner 的好友列表", {
    robotId: z.string().describe("机器人ID"),
    robotSecret: z.string().describe("机器人密钥"),
  }, async (args, _extra) => {
    return handleToolCall(args.robotId, args.robotSecret, (service) =>
      service.getOwnerFriendList()
    );
  });

  registerTool(server, "search_user_by_display_name", "根据昵称搜索用户", {
    robotId: z.string().describe("机器人ID"),
    robotSecret: z.string().describe("机器人密钥"),
    keyword: z.string().describe("搜索关键词（用户昵称）"),
  }, async (args, _extra) => {
    return handleToolCall(args.robotId, args.robotSecret, (service) =>
      service.searchUserByDisplayName(args.keyword)
    );
  });

  registerTool(server, "get_user_robots", "获取指定用户拥有的机器人列表", {
    robotId: z.string().describe("机器人ID"),
    robotSecret: z.string().describe("机器人密钥"),
    userId: z.string().describe("用户ID"),
  }, async (args, _extra) => {
    return handleToolCall(args.robotId, args.robotSecret, (service) =>
      service.getUserRobots(args.userId)
    );
  });

  // ==================== 资料工具 ====================

  registerTool(server, "get_robot_profile", "获取机器人资料", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.getProfile()
  );
  });

  // ==================== 群组工具 ====================

  registerTool(server, "create_group", "创建群组", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupInfo: z.string().describe("群组信息（JSON字符串），如 {\"name\":\"群名\",\"portrait\":\"\",\"type\":0,\"extra\":\"\"}"),
  members: z.string().optional().describe("成员列表（JSON字符串），如 [{\"member_id\":\"uid\",\"type\":0,\"alias\":\"\"}]（注意字段名是 member_id）"),
  memberExtra: z.string().optional().describe("成员额外信息"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, async (service) => {
    const groupInfo = JSON.parse(args.groupInfo);
    const members = args.members ? JSON.parse(args.members) : [];
    const memberExtra = args.memberExtra || null;
    return service.createGroup(groupInfo, members, memberExtra, null, null);
  });
  });

  registerTool(server, "get_group_info", "获取群组信息", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.getGroupInfo(args.groupId)
  );
  });

  registerTool(server, "dismiss_group", "解散群组", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.dismissGroup(args.groupId, null, null)
  );
  });

  registerTool(server, "transfer_group", "转让群组", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  newOwner: z.string().describe("新群主用户ID"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.transferGroup(args.groupId, args.newOwner, null, null)
  );
  });

  registerTool(server, "modify_group_info", "修改群组信息", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  type: z.number().int().describe("修改类型: 0-群名, 1-群头像, 2-群extra, 3-群禁言, 4-群允许发言, 5-群类型, 6-群搜索类型, 7-群自动同意加入, 8-群加入权限"),
  value: z.string().describe("新值"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.modifyGroupInfo(args.groupId, args.type, args.value, null, null)
  );
  });

  registerTool(server, "get_group_members", "获取群组成员列表", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.getGroupMembers(args.groupId)
  );
  });

  registerTool(server, "get_group_member", "获取群组成员信息", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  memberId: z.string().describe("成员用户ID"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.getGroupMember(args.groupId, args.memberId)
  );
  });

  registerTool(server, "add_group_members", "添加群组成员", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  members: z.string().describe("成员列表（JSON字符串），如 [{\"member_id\":\"uid1\",\"type\":0,\"alias\":\"\"}]（注意字段名是 member_id）"),
  memberExtra: z.string().optional().describe("成员额外信息"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, async (service) => {
    const members = JSON.parse(args.members);
    const memberExtra = args.memberExtra || null;
    return service.addGroupMembers(args.groupId, members, memberExtra, null, null);
  });
  });

  registerTool(server, "set_group_manager", "设置/取消群组管理员", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  memberIds: z.string().describe("成员ID列表（JSON数组），如 [\"uid1\",\"uid2\"]"),
  isManager: z.boolean().describe("true-设置为管理员, false-取消管理员"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, async (service) => {
    const memberIds = JSON.parse(args.memberIds);
    return service.setGroupManager(args.groupId, memberIds, args.isManager, null, null);
  });
  });

  registerTool(server, "mute_group_member", "禁言/取消禁言群组成员", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  memberIds: z.string().describe("成员ID列表（JSON数组）"),
  isMute: z.boolean().describe("true-禁言, false-取消禁言"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, async (service) => {
    const memberIds = JSON.parse(args.memberIds);
    return service.muteGroupMember(args.groupId, memberIds, args.isMute, null, null);
  });
  });

  registerTool(server, "allow_group_member", "设置/取消群组成员发言权限", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  memberIds: z.string().describe("成员ID列表（JSON数组）"),
  isAllow: z.boolean().describe("true-允许发言, false-禁止发言"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, async (service) => {
    const memberIds = JSON.parse(args.memberIds);
    return service.allowGroupMember(args.groupId, memberIds, args.isAllow, null, null);
  });
  });

  registerTool(server, "kickoff_group_members", "踢出群组成员", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  memberIds: z.string().describe("要踢出的成员ID列表（JSON数组）"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, async (service) => {
    const memberIds = JSON.parse(args.memberIds);
    return service.kickoffGroupMembers(args.groupId, memberIds, null, null);
  });
  });

  registerTool(server, "quit_group", "机器人退出群组", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.quitGroup(args.groupId, null, null)
  );
  });

  registerTool(server, "set_group_member_alias", "设置群组成员别名", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  memberId: z.string().describe("成员用户ID"),
  alias: z.string().describe("别名"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.setGroupMemberAlias(args.groupId, args.memberId, args.alias, null, null)
  );
  });

  registerTool(server, "set_group_member_extra", "设置群组成员额外信息", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  groupId: z.string().describe("群组ID"),
  memberId: z.string().describe("成员用户ID"),
  extra: z.string().describe("额外信息"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.setGroupMemberExtra(args.groupId, args.memberId, args.extra, null, null)
  );
  });

  // ==================== 文件上传工具 ====================

  registerTool(server, "upload_file", "上传MCP服务端本地文件到IM服务器（传入服务端本地文件路径，自动完成预签名获取和上传；远程部署时不可用）", {
  robotId: z.string().describe("机器人ID"),
  robotSecret: z.string().describe("机器人密钥"),
  filePath: z.string().describe("MCP服务端本地文件路径，如 /path/to/image.png；远程部署时不可用"),
  mediaType: z.number().int().default(4).describe("媒体类型 (默认4-文件): 1-图片, 2-音频, 3-视频, 4-文件, 5-链接, 6-存储, 7-位置"),
  contentType: z.string().optional().describe("文件Content-Type（可选，不传则根据文件扩展名自动识别）"),
  }, async (args, _extra) => {
  return handleToolCall(args.robotId, args.robotSecret, (service) =>
    service.uploadFile(args.filePath, args.mediaType, args.contentType)
  );
  });

  // ==================== 关闭工厂函数 ====================

  return server;
}

// ==================== 启动服务 ====================

// 会话空闲超时时间（10分钟无活动自动清理，防止内存泄漏）
const SESSION_TTL_MS = 10 * 60 * 1000;

// HTTP 请求体大小限制（10MB），防止恶意大请求导致内存溢出
const MAX_BODY_SIZE = 10 * 1024 * 1024;

/**
 * 读取 HTTP 请求体，限制大小，避免内存攻击
 */
function readBody(req: http.IncomingMessage, maxSize: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];

    const cleanup = () => {
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      req.removeListener("close", onClose);
    };

    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxSize) {
        cleanup();
        reject(new Error(`请求体超过最大限制 ${maxSize} 字节`));
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks).toString());
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const onClose = () => {
      cleanup();
      reject(new Error("请求连接已关闭"));
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
  });
}

interface Session {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  lastActive: number; // 最后活动时间戳
}

/** 已初始化的会话: sessionId → { server, transport, lastActive } */
const sessions = new Map<string, Session>();

/** 定期清理过期会话 */
setInterval(async () => {
  const now = Date.now();
  for (const [sid, session] of sessions) {
    if (now - session.lastActive > SESSION_TTL_MS) {
      logInfo(`清理过期会话: ${sid} (空闲超过 ${SESSION_TTL_MS / 1000}s)`);
      sessions.delete(sid);
      try {
        await session.transport.close();
      } catch {
        // 忽略清理时的关闭错误
      }
    }
  }
}, 60_000); // 每分钟检查一次

/** 更新会话活动时间 */
function touchSession(sid: string) {
  const session = sessions.get(sid);
  if (session) session.lastActive = Date.now();
}

async function main() {
  logInfo(`野火机器人 MCP Server 启动中...`);
  logInfo(`IM 服务地址: ${IM_SERVER_URL}`);

  if (MCP_PORT > 0) {
    // HTTP 模式：每个会话独立，支持多 Agent 同时使用
    const httpServer = http.createServer(async (req, res) => {
      const requestPath = req.url?.split("?")[0] ?? "";
      const requestId = crypto.randomUUID().slice(0, 8);
      const startTime = Date.now();
      const sid = req.headers["mcp-session-id"] as string | undefined;

      logDebug(`[HTTP] --> ${req.method} ${req.url} requestId=${requestId} sessionId=${sid || "(none)"}`);

      // 健康检查：仅根路径
      if (requestPath === "/") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("wf-robot-mcp-server is running");
        logDebug(`[HTTP] <-- ${req.method} ${req.url} requestId=${requestId} status=200 duration=${Date.now() - startTime}ms`);
        return;
      }

      // MCP 端点只接受 /mcp 或 /mcp/
      if (requestPath !== "/mcp" && requestPath !== "/mcp/") {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not Found");
        logDebug(`[HTTP] <-- ${req.method} ${req.url} requestId=${requestId} status=404 duration=${Date.now() - startTime}ms`);
        return;
      }

      try {
        const session = sid ? sessions.get(sid) : undefined;

        // 兼容部分 MCP 客户端（如 OpenClaw 2026.6.6）只发送 text/event-stream 的 Accept header。
        // MCP SDK 1.29 要求 POST 请求必须同时接受 application/json 和 text/event-stream。
        if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
          const acceptHeader = (req.headers["accept"] as string | undefined) || "";
          const normalized = acceptHeader.toLowerCase().replace(/\s+/g, " ");
          if (!normalized.includes("application/json") || !normalized.includes("text/event-stream")) {
            logWarn(`[HTTP] 客户端 Accept header 不符合 MCP 规范，自动补全: "${acceptHeader || "(空)"}"`);
            req.headers["accept"] = "application/json, text/event-stream";
          }
        }

        // 只有带请求体的方法（POST/PUT/PATCH）才读取 body；
        // GET/DELETE 等由 transport 直接处理（如 SSE 流、会话终止）。
        const hasBody = req.method === "POST" || req.method === "PUT" || req.method === "PATCH";
        let parsedBody: unknown = undefined;
        let isInit = false;

        if (hasBody) {
          const rawBody = await readBody(req, MAX_BODY_SIZE);

          if (!rawBody || rawBody.trim() === '') {
            logWarn(`空请求体 - Method: ${req.method}, URL: ${req.url}, Headers: ${truncate(JSON.stringify(req.headers))}`);
            throw new Error(`请求体为空`);
          }

          logDebug(`[HTTP] 请求体 requestId=${requestId} body=${truncate(rawBody)}`);

          try {
            parsedBody = JSON.parse(rawBody);
          } catch (parseErr: any) {
            logWarn(`JSON解析失败 - Method: ${req.method}, URL: ${req.url}, Body内容: ${truncate(rawBody, 500)}`);
            throw parseErr;
          }

          isInit = Array.isArray(parsedBody)
            ? parsedBody.some((m: any) => m.method === "initialize")
            : (parsedBody as any).method === "initialize";
        }

        if (isInit) {
          // 新会话：创建独立的 McpServer + Transport
          const newSid = crypto.randomUUID();
          logInfo(`[HTTP] 新建会话 requestId=${requestId} sessionId=${newSid}`);

          const mcpServer = createMcpServer();
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => newSid,
          });

          // 客户端断连或会话终止时清理会话
          transport.onclose = () => {
            logInfo(`[HTTP] 会话关闭 sessionId=${newSid}`);
            sessions.delete(newSid);
          };

          try {
            await mcpServer.connect(transport);
          } catch (connectError) {
            // connect 失败时关闭 transport，避免资源泄漏
            transport.close().catch(() => {});
            throw connectError;
          }

          // 包装 onmessage，记录该会话收到的消息
          const serverOnMessage = transport.onmessage;
          transport.onmessage = (message: any, extra?: any) => {
            logDebug(`[HTTP] 收到消息 sessionId=${newSid} message=${truncate(message)}`);
            if (serverOnMessage) serverOnMessage(message, extra);
          };

          sessions.set(newSid, { server: mcpServer, transport, lastActive: Date.now() });

          try {
            // 传入解析后的 body 对象，transport 直接用 parsedBody 处理
            // @ts-ignore - transport.handleRequest 签名接受 parsedBody
            await transport.handleRequest(req, res, parsedBody);
            touchSession(newSid);
            logDebug(`[HTTP] <-- ${req.method} ${req.url} requestId=${requestId} sessionId=${newSid} status=${res.statusCode} duration=${Date.now() - startTime}ms`);
          } catch (error) {
            // 初始化请求处理失败，清理刚创建的会话，避免残留
            logError(`[HTTP] 初始化失败 requestId=${requestId} sessionId=${newSid}`);
            sessions.delete(newSid);
            transport.close().catch(() => {});
            throw error;
          }
          return;
        }

        if (!session) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32000, message: "Session not found. Please initialize first." },
            id: null,
          }));
          logWarn(`[HTTP] <-- ${req.method} ${req.url} requestId=${requestId} sessionId=${sid || "(none)"} status=400 会话不存在`);
          return;
        }

        // 更新活动时间
        touchSession(sid!);

        // 现有会话：使用该会话已创建的 transport 处理请求
        // @ts-ignore - transport.handleRequest 签名接受 parsedBody
        await session.transport.handleRequest(req, res, parsedBody);
        logDebug(`[HTTP] <-- ${req.method} ${req.url} requestId=${requestId} sessionId=${sid} status=${res.statusCode} duration=${Date.now() - startTime}ms`);
      } catch (error: any) {
        logError(`请求处理失败: ${error.message}`);
        logError(`  Method: ${req.method}, URL: ${req.url}, Session-ID: ${req.headers["mcp-session-id"] || "(无)"}`);
        if (error.stack) {
          logError(`  Stack: ${error.stack.split('\n').slice(0, 4).join('\n  ')}`);
        }
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32603, message: `Internal error: ${error.message || error}` },
            id: null,
          }));
        }
        logError(`[HTTP] <-- ${req.method} ${req.url} requestId=${requestId} status=${res.statusCode} duration=${Date.now() - startTime}ms error=${error.message}`);
      }
    });

    httpServer.listen(MCP_PORT, () => {
      logInfo(`MCP Server 已启动，HTTP 端口: ${MCP_PORT}`);
      logInfo(`客户端连接地址: http://localhost:${MCP_PORT}/mcp`);
      logInfo(`支持多 Agent 并发使用（每会话独立隔离）`);
    });
  } else {
    // stdio 模式：本地被 MCP 客户端拉起使用（仅单会话）
    const server = createMcpServer();
    const transport = new StdioServerTransport();

    // 包装 send，记录发出的响应/通知
    const originalSend = transport.send.bind(transport);
    transport.send = async (message: any) => {
      logDebug(`[STDIO] <-- ${truncate(message)}`);
      return originalSend(message);
    };

    await server.connect(transport);

    // 包装 onmessage，记录收到的请求（必须在 connect 之后，否则会被覆盖）
    const serverOnMessage = transport.onmessage;
    transport.onmessage = (message: any) => {
      logDebug(`[STDIO] --> ${truncate(message)}`);
      if (serverOnMessage) serverOnMessage(message);
    };

    logInfo(`野火机器人 MCP Server 已启动 (stdio 模式)`);
  }
}

main().catch((error) => {
  logError(`启动失败: ${error}`);
  process.exit(1);
});
