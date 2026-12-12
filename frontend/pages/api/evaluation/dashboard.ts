// 评测页只读API：读取经过合成来源校验的已发布快照，无需业务数据库在线。

import type { NextApiRequest, NextApiResponse } from "next";
import { readFile } from "fs/promises";
import path from "path";
import { createHash } from "node:crypto";
import { validDashboard, withScreeningResults } from "@/utils/evaluation";
import type { EvaluationDashboard } from "@/types/evaluation";

/** 只允许读取固定发布文件；不接受用户传入的任意文件路径。 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ message: "只支持读取评测快照" });
  }
  try {
    const filename = process.env.EVALUATION_SNAPSHOT_PATH
      || path.resolve(process.cwd(), "..", "evaluation", "published", "dashboard.json");
    const source = await readFile(filename);
    const data = JSON.parse(source.toString("utf8")) as EvaluationDashboard;
    // 防止损坏快照被渲染为貌似成功的0或100%，不回退到硬编码示例。
    if (!validDashboard(data)) {
      throw new Error("invalid published snapshot");
    }
    // 历史下载和原接口继续输出原实验。网页可选加载同一批样本的独立复查结果。
    if (req.query.screening === "1" && req.query.download !== "1") {
      const cases = data.dataset.cases;
      cases.forEach(item => { delete item.reviewed_ids; });
      try {
        const extra = await readFile(path.join(path.dirname(filename), "screening.json"), "utf8");
        data.dataset.cases = withScreeningResults(cases, createHash("sha256").update(source).digest("hex"), JSON.parse(extra));
      } catch {
        // 没有新版实验或结果文件损坏时，只显示原始的关键词报告。
      }
    }
    res.setHeader("Cache-Control", "no-store");
    if (req.query.download === "1") {
      res.setHeader("Content-Disposition", 'attachment; filename="hireflow-evaluation.json"');
    }
    return res.status(200).json(data);
  } catch {
    // 不向浏览器暴露服务端目录和异常正文。
    return res.status(503).json({ message: "评测快照暂不可用，请稍后重试。" });
  }
}
