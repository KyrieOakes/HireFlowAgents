# 本机测试数据

`data/jobs/` 和 `data/resumes/` 用来放在本机测试的岗位与简历。目录由使用者按需创建，Git 默认忽略其中的内容。请先确认数据来源和授权，移除个人身份和联系方式。不要提交简历原件、业务导出文件或包含个人信息的实验报告。

## 公开演示

评测中心使用 [合成样本](../evaluation/datasets/smoke/) 和 [已发布的实验快照](../evaluation/published/)。样本包含 4 个场景，共 48 个岗位与简历的组合。合格人选由样例预设，未经招聘专家标注。

在项目根目录执行以下命令即可检查关键词初筛，不需要真实简历或模型密钥。

```bash
python evaluation/run_eval.py --target keyword --repetitions 3
```

展示评测结果时，在 `frontend` 目录执行 `npm run dev` 并访问 `http://localhost:3000/evaluation`。

## 自己的测试样本

- 命令行可以使用纯文本岗位和简历。先按需创建本地目录，再执行 `python -m app.cli run data/jobs/ai-engineer.txt data/resumes/`。
- 通过「简历库」可以上传 PDF、DOCX 或 TXT。解析和匹配会使用当前环境配置的模型服务。
- 测试新数据集时请在 `evaluation/datasets/` 下另建本地目录。不要把业务资料放进公开的 `smoke` 合成样本或 `published` 发布目录。
