/**
 * W6：泛词黑名单。人名/实体名不许是这些。
 * 只归一比较（去标点、小写），不改写入的原名。
 */
export const STOP_NAMES = new Set([
  '模型', '代码', '问题', '主人', '她', '他', '我', '你', '我们', '你们', '他们', '她们',
  '系统', '用户', '助手', '工具', '事情', '东西', '这个', '那个', '什么', '一个', '现在',
])

function norm(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/[\s·・.。,，、!！?？"'“”‘’「」『』()（）\-_~～]/g, '')
}

export function isStopName(s) {
  return STOP_NAMES.has(norm(s))
}
