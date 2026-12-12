// 岗位和简历详情共用该面板，仅翻译字段名，不改动解析出的原文及嵌套顺序。
import { useState } from "react";
import type { CandidateProfile, JDProfile } from "@/types";

interface Props {
  title: string;
  data: JDProfile | CandidateProfile | null;
  defaultOpen?: boolean;
}

const fieldLabels: Record<string, string> = {
  job_title: "岗位名称", required_skills: "必备技能", preferred_skills: "加分技能", responsibilities: "岗位职责",
  education_requirements: "学历要求", experience_requirements: "经验要求", technical_requirements: "技术要求",
  soft_skills: "软技能", location: "工作地点", company: "公司",
  candidate_id: "候选人编号", name: "姓名", email: "邮箱", phone: "电话", education: "教育经历",
  degree: "学历", school: "学校", major: "专业", start_year: "开始年份", end_year: "结束年份",
  skills: "技能", projects: "项目经历", description: "描述", technologies: "使用技术", role: "承担角色",
  work_experience: "工作经历", title: "职位", duration: "任职时间", certifications: "证书",
  strengths: "优势", risks: "待核实事项", missing_info: "缺失信息", estimated_years_of_experience: "预估工作年限",
  resume_filename: "简历文件", has_profile: "已解析",
};

/** 列表里的每个对象单独成组，避免把不同项目或工作经历的字段混在一起。 */
function ProfileValue({ field, value }: { field: string; value: unknown }) {
  if (value == null || value === "") return <span className="text-slate-500">未提供</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-slate-500">暂无</span>;
    return (
      <ul className="space-y-1.5">
        {value.map((item, index) => (
          <li key={index} className="border-l-2 border-slate-200 pl-2">
            <ProfileValue field={field} value={item} />
          </li>
        ))}
      </ul>
    );
  }
  if (typeof value === "object") {
    return (
      <dl className="space-y-2">
        {Object.entries(value).map(([key, item]) => (
          <div key={key} className="grid gap-1 sm:grid-cols-[6rem_minmax(0,1fr)]">
            <dt className="font-medium text-slate-500">
              {field === "projects" && key === "name" ? "项目名称" : fieldLabels[key] || key}
            </dt>
            <dd><ProfileValue field={key} value={item} /></dd>
          </div>
        ))}
      </dl>
    );
  }
  if (typeof value === "boolean") return <>{value ? "是" : "否"}</>;
  return <span className="whitespace-pre-wrap">{String(value)}{field === "estimated_years_of_experience" && typeof value === "number" && " 年"}</span>;
}

/** 折叠时只显示入口，展开后才渲染完整结构，保留调用页面设置的初始状态。 */
export default function JsonPanel({ title, data, defaultOpen = true }: Props) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  if (!data) return null;

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
        className="flex w-full items-center justify-between bg-slate-50 px-4 py-2.5 transition-colors hover:bg-slate-100"
      >
        <span className="text-sm font-medium text-slate-700">{title}</span>
        <span className="text-xs text-slate-500">{isOpen ? "收起 ▲" : "展开 ▼"}</span>
      </button>
      {isOpen && (
        <div className="max-h-96 overflow-auto bg-white p-4 text-sm leading-6 text-slate-800 [overflow-wrap:anywhere]">
          <ProfileValue field="" value={data} />
        </div>
      )}
    </div>
  );
}
