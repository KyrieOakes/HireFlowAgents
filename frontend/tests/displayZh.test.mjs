// 在 frontend 目录用支持 TypeScript 的 Node.js 运行 node --test tests/displayZh.test.mjs。
// 样例使用接口的原始标识，确保将来改文案不会改动工作流数据或误译技术名词。
import assert from "node:assert/strict";
import test from "node:test";
import {
  describeCall, dimensionLabel, errorText, interviewRecommendation, interventionText,
  progressText, sourceLabel, stopReasonLabel, traceText,
} from "../utils/displayZh.ts";

test("停止原因兼容新旧拼写，检索到证据不代表覆盖所有维度", () => {
  for (const value of ["evidence_collected", "Evidence Collected", " EVIDENCE-COLLECTED "]) {
    assert.equal(stopReasonLabel(value), "已找到相关证据");
  }
  assert.equal(stopReasonLabel("search_completed_without_evidence"), "检索结束，未找到相关证据");
  assert.equal(stopReasonLabel("new_reason"), "未识别的停止原因");
  for (const code of [
    "agent_budget_exhausted", "permanent_input_error", "missing_candidate_id", "model_call_failed",
    "tool_argument_repair_exhausted", "tool_retry_exhausted", "tool_permanent_error", "tool_security_blocked",
    "tool_unknown_error", "tool_execution_error", "agent_unknown_error", "agent_error",
  ]) {
    assert.doesNotMatch(stopReasonLabel(code), /[a-z_]|未识别/i);
  }
});

test("检索词、工具名称、参数和请求中的原值保持不变", () => {
  const query = "React Query、TypeScript 与 Agent 开发";
  const args = Object.freeze({ query, dimension: "technical_skills", top_k: 3 });
  const call = Object.freeze({ tool_name: "search_resume_evidence", arguments: args, status: "success" });
  assert.deepEqual(describeCall(call), { tool: "检索简历证据", status: "成功", dimension: "技术技能", query, limit: 3 });
  assert.equal(call.tool_name, "search_resume_evidence");
  assert.equal(call.arguments.dimension, "technical_skills");
  assert.equal(describeCall({ ...call, tool_name: "search resume evidence" }).tool, "检索简历证据");
  assert.equal(describeCall({ ...call, arguments: { query_text: query, category: "project" } }).dimension, "项目相关性");
});

test("覆盖检查和失败调用没有检索词时不补造参数", () => {
  const call = { tool_name: "inspect_evidence_coverage", status: "success", arguments: {} };
  assert.deepEqual(describeCall(call), { tool: "检查证据覆盖情况", status: "成功", dimension: "", query: "", limit: undefined });
  assert.equal(describeCall({ ...call, tool_name: "future_tool" }).tool, "其他工具");
  for (const status of ["empty", "failed", "blocked", "correctable_error"]) {
    assert.doesNotMatch(describeCall({ ...call, status }).status, /成功|未知|[a-z]/i);
  }
  assert.equal(dimensionLabel("work_experience"), "工作经验");
  assert.equal(dimensionLabel("domain relevance"), "领域相关性");
  assert.equal(dimensionLabel("risk_penalty"), "风险扣分");
  assert.equal(dimensionLabel("new_dim"), "其他维度");
});

test("系统摘要按词翻译，保留同名技术词和文件名", () => {
  assert.equal(traceText("Skill：search_resume_evidence，Query：React Query，Observation：evidence collected"),
    "技能：检索简历证据，检索词：React Query，执行结果：已找到相关证据");
  assert.equal(traceText("已覆盖 technical_skills 和 project_relevance"), "已覆盖技术技能和项目相关性");
  assert.equal(traceText("Found 3 pieces of evidence."), "找到 3 条证据");
  assert.equal(sourceLabel("resume_page_2"), "简历第 2 页");
  assert.equal(sourceLabel("Agent Query 2026.pdf"), "Agent Query 2026.pdf");
});

test("进度中仅改系统部分，姓名和进度数字保持原样", () => {
  assert.equal(progressText("Evidence Agent 已完成：Agent Chen（2/6）"), "已完成证据检索：Agent Chen（2/6）");
  assert.equal(progressText("Match Agent 正在评分：李明"), "正在评分：李明");
  assert.equal(progressText("Ranking Agent 正在从 12 人中生成 Top 5"), "正在从 12 人中选出前 5 名");
  assert.equal(progressText("正在恢复工作流，人工动作：retry_agent"), "正在恢复工作流，已选择“重新检索”");
  assert.doesNotMatch(progressText("证据 Agent 的自动重试已耗尽，请选择后续操作"), /Agent/);
});

test("人工处理和网络提示不直接显示错误码", () => {
  assert.equal(interventionText("TOOL_RETRY_EXHAUSTED", "工具 search_resume_evidence 执行失败: Connection refused"),
    "无法连接服务，已达到重试次数上限");
  assert.match(errorText("Failed to fetch"), /无法连接服务/);
  assert.doesNotMatch(errorText("query 必须是 1-300 字符的具体检索词"), /query/);
  assert.doesNotMatch(errorText("JD profile 为空，无法检索证据"), /JD|profile/);
});

test("面试建议严格区分肯定、暂缓和否定，未知值不擅自推荐", () => {
  assert.deepEqual(["Strongly Recommend", "Recommend", "Hold", "Not Recommend", "unknown"].map(interviewRecommendation),
    ["强烈推荐", "推荐", "暂缓决定", "不推荐", "暂无明确建议"]);
});
