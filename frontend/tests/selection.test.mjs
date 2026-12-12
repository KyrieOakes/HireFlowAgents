// 本机运行 node --test tests/selection.test.mjs，验证编辑条件和候选人复查不会误改名单。
import assert from "node:assert/strict";
import test from "node:test";
import { appendSource, confirmedCriteria, descriptionForCopy, draftOptions, profileOptions, selectionFor } from "../utils/selection.ts";

test("未采用建议和模型给的说明不进入匹配", () => {
  assert.deepEqual(confirmedCriteria([
    { label: "Python", suggested: true, level: "off" },
    { label: " SQL  ", reason: "理由", level: "interview" },
  ]), [{ label: "SQL", level: "interview" }]);
});

test("重开校准保留修改结果并合并同名技能", () => {
  const original = { required_skills: ["Python"], preferred_skills: ["python", "Go"], interview_checks: ["发布"] };
  assert.deepEqual(profileOptions(original), [
    { label: "发布", level: "interview" }, { label: "Python", level: "required" }, { label: "Go", level: "preferred" },
  ]);
});

test("补看改变入围对象但不扩大人数，撤销后恢复", () => {
  const plan = { budget: 3, recommended: ["甲", "乙", "丙"] };
  assert.deepEqual([...selectionFor(plan, ["丁"])], ["丁", "甲", "乙"]);
  assert.deepEqual([...selectionFor(plan, ["丁", "戊"])], ["丁", "戊", "甲"]);
  assert.deepEqual([...selectionFor(plan, [])], ["甲", "乙", "丙"]);
});

test("截图文字追加，保留此前手动输入", () => {
  assert.equal(appendSource(" 岗位要求 ", " Python "), "岗位要求\n\nPython");
  assert.equal(appendSource("", "负责上线"), "负责上线");
});

test("选择整理稿补充 Python 可以撤销。保留原文时不向岗位添加任何建议", () => {
  const options = [{ label: "Python", level: "off", suggested: true }, { label: "SQL", level: "required" }];
  assert.deepEqual(draftOptions(options, true, ["Python"]), [options[1]]);
  assert.equal(draftOptions(options, false, ["Python"])[0].level, "preferred");
  assert.equal(draftOptions(options, false, [])[0].level, "off");
  const edited = [{ label: "SQL", level: "off", reason: "已删除" }];
  assert.deepEqual(confirmedCriteria(draftOptions(options, false, [], edited)), []);
});

test("岗位说明只附带已确认的必备与加分条件", () => {
  const profile = { required_skills: ["Python"], preferred_skills: ["SQL"], interview_checks: ["团队协作"] };
  assert.equal(descriptionForCopy("原描述", profile), "原描述");
  profile.calibration = { confirmed: true };
  assert.equal(descriptionForCopy("原描述", profile), "原描述\n\n必备条件：Python\n加分项：SQL");
});
