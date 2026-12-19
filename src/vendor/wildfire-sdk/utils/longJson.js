/**
 * 野火 Java 服务端的 long 字段在 JSON 中必须是数字字面量，例如：
 *   {"messageUid":593390215880546177}
 * 传字符串会被 Gson 解析成 0，导致 INVALID_PARAMETER。
 *
 * JavaScript 的 JSON.stringify 无法精确输出超过 Number.MAX_SAFE_INTEGER 的 number，
 * 所以这里把已知 long 字段的十进制字符串在序列化时还原成数字字面量。
 * 只处理白名单字段，且值必须是纯数字，避免把普通字符串 ID 误转成数字。
 */
const LONG_FIELDS = new Set([
  "messageUid",
  "messageId",
  "beforeUid",
  "feedId",
  "replyId",
  "commentId",
  "streamId",
  "sessionId",
  "audioSSRC",
  "videoSSRC",
  "lastMessageId",
]);

const SENTINEL = "__WF_LONG_LITERAL__";

function isLongLike(value) {
  return (
    value &&
    typeof value === "object" &&
    typeof value.toString === "function" &&
    typeof value.low === "number" &&
    typeof value.high === "number"
  );
}

export function stringifyWithLongs(value) {
  const json = JSON.stringify(value, (key, item) => {
    if (!LONG_FIELDS.has(key)) return item;
    if (typeof item === "string" && /^-?\d+$/.test(item)) {
      return SENTINEL + item;
    }
    if (typeof item === "bigint") {
      return SENTINEL + item.toString();
    }
    if (isLongLike(item)) {
      return SENTINEL + item.toString();
    }
    return item;
  });
  return json.replace(new RegExp(`"${SENTINEL}(-?\\d+)"`, "g"), "$1");
}

export default stringifyWithLongs;
