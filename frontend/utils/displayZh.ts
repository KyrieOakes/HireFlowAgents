// 只在渲染时翻译约定的字段值。请求、存储和人工操作始终使用原始标识。
import type { AgentToolCallTrace } from "../types";

type Labels = Record<string, string>;

/** 兼容不同模型返回的空格、下划线和连字符，不改动真实检索词。 */
function lookup(labels: Labels, value: string): string | undefined {
  const key = (value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : undefined;
}

const dimensions: Labels = {
  technical_skills: "技术技能", project_relevance: "项目相关性", experience: "工作经验",
  education: "教育背景", domain_relevance: "领域相关性", communication: "沟通表达", risk_penalty: "风险扣分",
  technical: "技术技能", technical_skill: "技术技能", skill: "技术技能", skills: "技术技能",
  project: "项目相关性", projects: "项目相关性", project_experience: "项目相关性",
  work_experience: "工作经验", edu: "教育背景", domain: "领域相关性",
  技术: "技术技能", 项目: "项目相关性", 项目经验: "项目相关性", 经历: "工作经验",
  教育: "教育背景", 学历: "教育背景", 行业: "领域相关性", 领域: "领域相关性",
};

const tools: Labels = {
  search_resume_evidence: "检索简历证据", search_evidence: "检索简历证据",
  resume_search: "检索简历证据", search_resume: "检索简历证据",
  inspect_evidence_coverage: "检查证据覆盖情况", check_evidence_coverage: "检查证据覆盖情况",
  inspect_coverage: "检查证据覆盖情况",
};

const reasons: Labels = {
  evidence_collected: "已找到相关证据",
  search_completed_without_evidence: "检索结束，未找到相关证据",
  agent_budget_exhausted: "已达到检索轮数或工具调用次数上限",
  permanent_input_error: "输入信息有误，无法继续检索",
  missing_candidate_id: "缺少候选人编号",
  model_call_failed: "模型调用失败",
  tool_argument_repair_exhausted: "多次修正检索参数后仍然无效",
  tool_retry_exhausted: "已达到工具重试次数上限",
  tool_permanent_error: "工具出错，无法自动恢复",
  tool_security_blocked: "检索请求被安全规则拦截",
  tool_unknown_error: "工具发生未知错误",
  tool_execution_error: "工具执行失败",
  agent_unknown_error: "证据检索发生未知错误",
  agent_error: "证据检索出错",
};

const callStatuses: Record<AgentToolCallTrace["status"], string> = {
  success: "成功", empty: "未找到证据", correctable_error: "参数有误", failed: "执行失败", blocked: "已拦截",
};

const actions: Labels = {
  retry_agent: "重新检索", continue_with_warning: "保留警告并继续", skip_failed: "跳过检索失败的候选人",
  abort: "终止本轮", approve_shortlist: "确认面试名单", reject: "退回名单", modify: "调整名单",
};

/** 评分、岗位权重和证据轨迹共用同一套维度名称。 */
export function dimensionLabel(value: string): string {
  return lookup(dimensions, value) ?? (/[一-龥]/.test(value) ? value : "其他维度");
}

/** 停止原因不代表证据完整程度，覆盖率由接口单独提供。 */
export function stopReasonLabel(value: string): string {
  return lookup(reasons, value) ?? (/[一-龥]/.test(value) ? value : "未识别的停止原因");
}

/** 把一次调用转换成只读视图，保留模型原本使用的检索词及返回条数上限。 */
export function describeCall(call: AgentToolCallTrace) {
  const args = call.arguments || {};
  const dimension = args.dimension || args.category || args.evidence_type;
  const query = args.query || args.query_text || args.search_query;
  return {
    tool: lookup(tools, call.tool_name) ?? "其他工具",
    status: lookup(callStatuses, call.status) ?? "状态未知",
    dimension: typeof dimension === "string" && dimension ? dimensionLabel(dimension) : "",
    query: typeof query === "string" ? query : "",
    limit: Number.isInteger(args.top_k) && args.top_k > 0 ? args.top_k : undefined,
  };
}

// 从固定字典生成匹配规则，新增工具或停止原因时只需要补充上方的表。
// 名字之间允许空格和连字符。短别名如 skill 仅在结构化字段中使用，避免误改自然语言。
const traceTerms = { ...tools, ...reasons, ...Object.fromEntries(
  Object.entries(dimensions).filter(([key]) => key.includes("_")),
) };
const termPattern = new RegExp(
  "\\b(?:" + Object.keys(traceTerms).sort((a, b) => b.length - a.length).join("|").replace(/_/g, "[ _-]+") + ")\\b", "gi",
);

/** 只翻译轨迹说明中的系统术语。检索词、引用原文和邮件内容不经过此函数。 */
export function traceText(value: string): string {
  return value
    .replace(termPattern, key => lookup(traceTerms, key) ?? key)
    .replace(/(?:\bEvidence|证据)\s*Agent\b\s*/gi, "证据检索")
    .replace(/\bAgent 模型/g, "模型")
    .replace(/\bAgent\s+(?=[\u4e00-\u9fff])/gi, "系统")
    .replace(/\bTool Call\b/gi, "工具调用")
    // 只匹配标签或参数校验提示，保留 React Query 等技术名。
    .replace(/\b(?:Query|query_text|search_query)\b(?=\s*[:：=]| 必须是)/gi, "检索词")
    .replace(/\bObservation\b(?=\s*[:：=])/gi, "执行结果")
    .replace(/\bcovered_dimensions\b/gi, "已覆盖维度")
    .replace(/\bmissing_dimensions\b/gi, "缺失维度")
    .replace(/\bcoverage_rate\b/gi, "覆盖率")
    .replace(/\bresult_count\b/gi, "结果数量")
    .replace(/\btop_k\b/gi, "返回条数上限")
    .replace(/\bcandidate_id\b/gi, "候选人编号")
    .replace(/\bdimension\b(?=\s*[:：=])/gi, "证据维度")
    .replace(/\bSkill\b(?=\s*[:：=])/gi, "技能")
    .replace(/\bJD(?: profile)?\b/g, "岗位要求")
    .replace(/^Found (\d+) (?:pieces of evidence|results?)\.?$/i, "找到 $1 条证据")
    .replace(/^No (?:evidence|results?) found\.?$/i, "未找到证据")
    .replace(/^Tool (?:call |execution )?successful\.?$/i, "工具执行成功")
    .replace(/([\u4e00-\u9fff]) +(?=[\u4e00-\u9fff])/g, "$1");
}

/** 只改系统生成的进度前缀，候选人姓名即使与操作名重合也原样显示。 */
export function progressText(value: string): string {
  const candidate = value.match(/^(Evidence Agent|Match Agent) (正在检索|正在评分|已完成)：(.+)$/);
  if (candidate) {
    const [, phase, state, name] = candidate;
    const completed = phase === "Evidence Agent" ? "已完成证据检索" : "已完成匹配评分";
    return `${state === "已完成" ? completed : state}：${name}`;
  }
  return value
    .replace(/^(Evidence|Match) Agent 开始(检索|评分) (\d+) 名候选人，并发上限 (\d+)/,
      (_, phase, _task, count, limit) => `开始为 ${count} 名候选人${phase === "Evidence" ? "检索证据" : "评分"}，每次最多同时处理 ${limit} 人`)
    .replace(/^(Evidence|Match) Agent 完成 /, "已完成 ")
    .replace(/^Ranking Agent 正在从 (\d+) 人中生成 Top (\d+)/, "正在从 $1 人中选出前 $2 名")
    .replace(/^Ranking Agent 已生成 Top (\d+)/, "已生成前 $1 名候选人名单")
    .replace("正在等待后端执行", "正在等待处理")
    .replace("证据 Agent 的自动重试已耗尽", "证据检索已达到自动重试次数上限")
    .replace("证据 Agent", "证据检索")
    .replace("正在从 PostgreSQL 读取岗位和候选人", "正在读取岗位和候选人信息")
    .replace("正在从 checkpoint 恢复", "正在从上次暂停处继续")
    .replace(/人工动作：(\w+)/, (_, action) => `已选择“${lookup(actions, action) ?? "人工处理"}”`);
}

/** 将常见连接错误翻译成可操作的提示，保留后端给出的中文说明。 */
export function errorText(value: string): string {
  return traceText(value)
    .replace("请先通过 /workflow/run 启动筛选工作流", "请先在“匹配与面试”中开始匹配")
    .replace("RAG 索引", "简历证据索引")
    .replace("所有证据检索失败候选人均被跳过", "已跳过所有检索失败的候选人")
    .replace(/ ?checkpoint/g, "上次保存的进度")
    .replace(/ ?Qdrant ?/g, "向量数据库")
    .replace(/ ?Embedding ?模型/g, "文本向量模型")
    .replace(/工具(检索简历证据|检查证据覆盖情况)执行失败: */g, "$1失败，")
    .replace(/Failed to fetch|NetworkError when attempting to fetch resource\.?|Load failed/gi, "无法连接服务，请检查网络和服务是否已启动")
    .replace(/Internal Server Error/gi, "服务内部出错，请稍后重试")
    .replace(/Connection (?:refused|error)/gi, "无法连接服务")
    .replace(/Request timed out|TimeoutError/gi, "请求超时，请稍后重试");
}

/** 错误码和错误消息可能表达同一件事，避免将相同提示展示两次。 */
export function interventionText(code: string, message: string): string {
  const reason = lookup(reasons, code);
  const detail = errorText(message).replace(/^(检索简历证据|检查证据覆盖情况)失败，/, "");
  if (!reason) return detail || "检索中断，请选择后续操作";
  if (code === "TOOL_RETRY_EXHAUSTED" && detail && !detail.includes(reason)) {
    return `${detail}，已达到重试次数上限`;
  }
  return detail && !detail.includes(reason) ? `${reason}（${detail}）` : detail || reason;
}

/** 仅翻译系统生成的来源，保留上传文件名和自定义来源。 */
export function sourceLabel(value?: string): string {
  if (typeof value !== "string" || !value) return "简历片段";
  const sources: Labels = { text_upload: "粘贴的简历", resume_parse: "简历解析", matching_auto_rebuild: "匹配时补建的简历索引" };
  return lookup(sources, value) ?? value.replace(/^resume_page_(\d+)$/, "简历第 $1 页");
}

/** 面试评价与匹配等级使用不同的枚举。 */
export function interviewRecommendation(value: string): string {
  const labels: Labels = { strongly_recommend: "强烈推荐", recommend: "推荐", hold: "暂缓决定", not_recommend: "不推荐" };
  return lookup(labels, value) ?? (/[一-龥]/.test(value) ? value : "暂无明确建议");
}
