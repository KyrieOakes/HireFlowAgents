// 评测页只读API：读取经过合成来源校验的已发布快照，无需业务数据库在线。

import type { NextApiRequest, NextApiResponse } from "next";
import { readFile } from "fs/promises";
import path from "path";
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
    const data = JSON.parse(await readFile(filename, "utf8")) as EvaluationDashboard;
    // 防止损坏快照被渲染为貌似成功的0或100%，不回退到硬编码示例。
    if (data.schema_version !== "1.1" || data.scope?.dataset_kind !== "synthetic"
      || data.scope.reviewer_type !== "ai" || data.reviews?.length !== data.review?.total
      || data.review.total !== data.review.supported + data.review.unsupported + data.review.not_applicable) {
      throw new Error("invalid published snapshot");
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
