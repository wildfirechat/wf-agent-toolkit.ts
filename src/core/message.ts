import { randomUUID } from "node:crypto";

export const AGENT_MESSAGE_TYPE = {
  question: 200,
  answer: 201,
  approval: 202,
  approvalResult: 203,
  goal: 206,
  command: 207,
  taskProgress: 208,
  commandResult: 209,
} as const;

export const PERSIST_FLAG = {
  notPersist: 0,
  persist: 1,
  persistAndCount: 3,
  transparent: 4,
} as const;

export const CONVERSATION_TYPE = {
  private: 0,
  group: 1,
  chatroom: 2,
  channel: 3,
  customerService: 4,
} as const;

export interface Conversation {
  type: number;
  target: string;
  line: number;
}

export interface AgentRef {
  provider: string;
  agentId: string;
  label?: string;
  model?: string;
}

export interface AgentQuestion {
  id: string;
  header?: string;
  question: string;
  detail?: string;
  options?: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
  intent?: { kind: string; approve: string };
}

export interface AgentMilestone {
  label: string;
  done: boolean;
}

export interface AgentTask {
  id: string;
  label: string;
  kind?: string;
  status?: string;
  detail?: string;
  reason?: string;
  progress?: number;
  updatedAt?: number;
  [key: string]: unknown;
}

export function makeConversation(type: number, target: string, line = 0): Conversation {
  return { type, target, line };
}

export function textPayload(text: string, options: { mentionedType?: number; mentionedTargets?: string[]; extra?: string } = {}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    type: 1,
    persistFlag: PERSIST_FLAG.persistAndCount,
    searchableContent: text,
  };
  if (options.mentionedType !== undefined) payload.mentionedType = options.mentionedType;
  if (options.mentionedTargets) payload.mentionedTargets = options.mentionedTargets;
  if (options.extra !== undefined) payload.extra = options.extra;
  return payload;
}

export function imagePayload(options: {
  downloadUrl: string;
  thumbnailBase64: string;
  width: number;
  height: number;
  name?: string;
}): Record<string, unknown> {
  return {
    type: 3,
    persistFlag: PERSIST_FLAG.persistAndCount,
    searchableContent: options.name || "[图片]",
    mediaType: 1,
    remoteMediaUrl: options.downloadUrl,
    binaryContent: options.thumbnailBase64,
    content: JSON.stringify({ w: options.width, h: options.height }),
  };
}

export function filePayload(options: {
  downloadUrl: string;
  name: string;
  size: number;
}): Record<string, unknown> {
  return {
    type: 5,
    persistFlag: PERSIST_FLAG.persistAndCount,
    searchableContent: options.name,
    mediaType: 4,
    remoteMediaUrl: options.downloadUrl,
    content: String(options.size),
  };
}

function compactObject<T extends Record<string, unknown>>(obj: T): T {
  for (const key of Object.keys(obj)) {
    if (obj[key] === undefined) delete obj[key];
  }
  return obj;
}

export function makeQuestionContent(input: {
  qid?: string;
  questions: AgentQuestion[];
  state?: string;
  agent?: AgentRef;
}): Record<string, unknown> {
  return compactObject({
    qid: input.qid || randomUUID(),
    questions: input.questions,
    state: input.state || "pending",
    agent: input.agent,
  });
}

export function makeApprovalContent(input: {
  aid?: string;
  toolName: string;
  reason?: string;
  state?: string;
  agent?: AgentRef;
}): Record<string, unknown> {
  return compactObject({
    aid: input.aid || randomUUID(),
    toolName: input.toolName,
    reason: input.reason,
    state: input.state || "pending",
    agent: input.agent,
  });
}

export function makeGoalContent(input: {
  gid?: string;
  title?: string;
  objective?: string;
  state?: string;
  stage?: string;
  progress?: number;
  milestones?: AgentMilestone[];
  updatedAt?: number;
  roundsStarted?: number;
  agent?: AgentRef;
}): Record<string, unknown> {
  const title = input.title || input.objective || "";
  const state = input.state || "active";
  return compactObject({
    ver: 2,
    gid: input.gid || randomUUID(),
    title,
    state,
    stage: input.stage,
    progress: input.progress,
    milestones: input.milestones,
    updatedAt: input.updatedAt ?? Date.now(),
    agent: input.agent,
    // v1 兼容字段
    objective: title,
    phase: state,
    roundsStarted: input.roundsStarted,
  });
}

export function makeTaskProgressContent(input: {
  flowId?: string;
  tasks: AgentTask[];
  updatedAt?: number;
  agent?: AgentRef;
}): Record<string, unknown> {
  return compactObject({
    ver: 2,
    flowId: input.flowId || randomUUID(),
    updatedAt: input.updatedAt ?? Date.now(),
    tasks: input.tasks,
    agent: input.agent,
  });
}

export function makeCommandResultContent(input: {
  op: string;
  seq: number;
  robotId?: string;
  cwd?: string;
  root?: string;
  dirs?: string[];
  total?: number;
  truncated?: boolean;
}): Record<string, unknown> {
  return compactObject({
    ver: 1,
    op: input.op,
    seq: input.seq,
    robotId: input.robotId,
    cwd: input.cwd,
    root: input.root,
    dirs: input.dirs,
    total: input.total,
    truncated: input.truncated,
  });
}

export function digestForAgentContent(type: number, content: Record<string, any>): string {
  switch (type) {
    case AGENT_MESSAGE_TYPE.question: {
      const questions = Array.isArray(content.questions) ? content.questions : [];
      const first = questions[0];
      if (!first) return "🤔 需要你确认";
      const header = first.header ? `【${first.header}】` : "";
      return `🤔 ${header}${first.question || ""}`.trim();
    }
    case AGENT_MESSAGE_TYPE.answer: {
      const answers = Array.isArray(content.answers) ? content.answers : [];
      if (!answers.length) return "（已作答）";
      const pieces: string[] = [];
      for (const answer of answers) {
        if (Array.isArray(answer?.selected) && answer.selected.length) {
          pieces.push(answer.selected.join("、"));
        } else if (answer?.custom) {
          pieces.push(String(answer.custom));
        }
      }
      return pieces.length ? `已选择：${pieces.join("；")}` : "（已作答）";
    }
    case AGENT_MESSAGE_TYPE.approval: {
      const reason = content.reason ? `（${content.reason}）` : "";
      return `🔐 工具审批：${content.toolName || "未知工具"}${reason}`;
    }
    case AGENT_MESSAGE_TYPE.approvalResult:
      return content.action === "approve" ? "（已同意）" : "（已拒绝）";
    case AGENT_MESSAGE_TYPE.goal: {
      const title = content.title || content.objective || "目标";
      const state = content.state || content.phase || "";
      return `🎯 ${title}${state ? `（${state}）` : ""}`;
    }
    case AGENT_MESSAGE_TYPE.taskProgress: {
      const tasks = Array.isArray(content.tasks) ? content.tasks : [];
      if (!tasks.length) return "🧩 任务：无";
      const running = tasks.filter((task: any) => task?.status === "running").length;
      const failed = tasks.filter((task: any) => task?.status === "failed").length;
      if (running > 0) return `🧩 任务 ${tasks.length}（${running} 运行中）`;
      if (failed === tasks.length) return `🧩 任务 ${tasks.length}（全部失败）`;
      return `🧩 任务 ${tasks.length}（全部完成）`;
    }
    default:
      return "";
  }
}

export function buildAgentPayload(type: number, content: Record<string, any>, options: { extra?: string } = {}): Record<string, unknown> {
  const persistFlag =
    type === AGENT_MESSAGE_TYPE.command || type === AGENT_MESSAGE_TYPE.commandResult
      ? PERSIST_FLAG.transparent
      : PERSIST_FLAG.persist;
  const payload: Record<string, unknown> = {
    type,
    persistFlag,
    searchableContent: digestForAgentContent(type, content),
    content: JSON.stringify(content),
  };
  if (options.extra !== undefined) payload.extra = options.extra;
  return payload;
}

export function buildQuestionPayload(input: {
  qid?: string;
  questions: AgentQuestion[];
  state?: string;
  agent?: AgentRef;
  extra?: string;
}): Record<string, unknown> {
  return buildAgentPayload(AGENT_MESSAGE_TYPE.question, makeQuestionContent(input), { extra: input.extra });
}

export function buildApprovalPayload(input: {
  aid?: string;
  toolName: string;
  reason?: string;
  state?: string;
  agent?: AgentRef;
  extra?: string;
}): Record<string, unknown> {
  return buildAgentPayload(AGENT_MESSAGE_TYPE.approval, makeApprovalContent(input), { extra: input.extra });
}

export function buildGoalPayload(input: Parameters<typeof makeGoalContent>[0] & { extra?: string }): Record<string, unknown> {
  return buildAgentPayload(AGENT_MESSAGE_TYPE.goal, makeGoalContent(input), { extra: input.extra });
}

export function buildTaskProgressPayload(input: Parameters<typeof makeTaskProgressContent>[0] & { extra?: string }): Record<string, unknown> {
  return buildAgentPayload(AGENT_MESSAGE_TYPE.taskProgress, makeTaskProgressContent(input), { extra: input.extra });
}

export function buildCommandResultPayload(input: Parameters<typeof makeCommandResultContent>[0] & { extra?: string }): Record<string, unknown> {
  return buildAgentPayload(AGENT_MESSAGE_TYPE.commandResult, makeCommandResultContent(input), { extra: input.extra });
}

export function parseAgentContent(payload: Record<string, any> | undefined | null): Record<string, any> {
  if (!payload || typeof payload !== "object") return {};
  const raw = payload.content;
  if (!raw) return {};
  if (typeof raw === "object") return raw as Record<string, any>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}
