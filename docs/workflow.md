# 匹配流程与接口

[返回首页](../README.md) · [运行指南](setup.md) · [工作流](#工作流与人工确认) · [接口速查](#接口速查) · [源码导航](#源码导航)

## 筛选与排名

**为什么第 6 名过了建议线，却没出现在前 5 名里？** 下图是合成数据。季禾得了 67.2 分，超过了 65 分的面试建议线，但比第 5 名低 5.2 分。系统先按名额截取前 5 名，再默认勾选其中达到建议线的人。

![全部评分与调整排名。季禾排第六，项目得分 19 分。第二名和第五名的简历正文相同。](images/review.png)

在「匹配与面试」打开 **全部评分 · 调整排名**。点姓名可以查简历原文。接下来根据问题选择操作。

| 你想做什么 | 怎么操作 | 需要重新评分吗 |
| --- | --- | --- |
| 更看重项目经历 | 选「项目优先」。先看项目分，同分看总分，再同分沿用原顺序。也可按技术或经验排序。 | 无需重评 |
| 先不考虑某个人 | 点「暂缓」，下一位按顺序补上。 | 无需重评 |
| 解决相同简历占两个名额的问题 | 先核对第 2 和第 5 名，再勾选「相同正文只占一个名额」。图中第 6 名就能补进来。 | 无需重评 |
| 补看从未评分的人，或改了岗位要求 | 点「新匹配设置」，进入「初筛复查」，核对评分人数后再开始。 | 需要新匹配 |

当人选或顺序发生变化时，点「应用并核对名单」生成待确认的新版本。用「返回上一版」对照变化，原记录会保留。相同正文只比较去掉首尾空白后的非空文字，不会合并或删除简历，也不代表两条记录属于同一人。

### 先决定评谁，再决定看谁

以 40 份已解析简历、想看前 5 名为例。

1. **初筛看 40 份。** 本地核对技能标签、别名和项目原文。必备项占 70 分，加分项占 30 分，项目线索用于同分比较。「Python 或 Go，掌握一门」命中任意一门就算满足，不重复加分。没有写明的经历留待核实。
2. **详细评分默认最多 15 份。** 要看前 N 名时，上限是 `max(3 × N, 15)`，人数不足就全评。选「全部」时默认评所有已解析简历。看前 5 名也可以只评 10 份或 5 份，后者没有第 6 名可供补位。
3. **先看前 5 名。** 模型为技术、项目、经验、教育、领域和沟通六项打分，满分依次为 30、20、15、10、10、5。代码把合计分除以 90 再乘以 100，扣除 0 到 10 分风险分，限制在 0 到 100 分并保留一位小数。65 分起建议面试，80 分起强烈推荐。最终名单由招聘人员勾选确认。

### 怎么减少漏选

- **建岗时核对条件。** 在「岗位管理」粘贴文字或截图，也可以上传 PNG、JPG 或 PDF。文件上限 10 MB、图片上限 2400 万像素、PDF 最多 10 页、正文最多 2 万字。先核对识别结果，再选「用原文创建」或「AI 整理并对比」。例如 AI 补充了 Python，可将它设为加分项、改为必备项，或保留原文。保存前可预览哪些人会受影响。
- **评分前检查变化名单。** 「初筛复查」在本地运行。主动点「AI 复查临界人选」时，模型最多检查 6 份暂未入围的资料。建议中的引文必须能在对应简历里找到。手动补看会显示谁让出名额，可以撤销。补看的人仍需接受详细评分。
- **注意数据范围。** AI 整理会提交岗位标题和正文。AI 复查会提交岗位要求和有限的简历片段。临时编号和联系方式过滤无法保证完全匿名。使用云端服务前请确认资料已获授权。简历解析、评分和面试等步骤也会使用配置的模型。

## 工作流与人工确认

岗位解析、简历解析和面试跟进各有独立接口。核心匹配从 `POST /workflow/run` 进入 LangGraph。图控制执行顺序，只有证据检索环节允许 Agent 根据上次搜索结果决定下一步查什么。

| 阶段 | 系统做什么 | 人在哪里介入 |
| --- | --- | --- |
| 准备 | 复用已解析的岗位和简历，执行初筛，检查 Qdrant 索引。缺失时尝试从 PostgreSQL 原文重建。 | 开始前核对岗位条件和初筛名单。 |
| 查证 | 证据 Agent 只检索当前候选人的简历，检查证据覆盖情况。优先覆盖不同维度，最多将 3 段检索结果交给评分模型。 | 原文不足时标记待核实。检索故障需要人工处理时，可重试、带警告继续、跳过失败者或终止。 |
| 评分与排名 | 匹配 Agent 对入围者逐人评分，排名 Agent 排序后取前 N 名。单人模型评分失败时有规则评分兜底。 | 打开「匹配过程与证据记录」，核对工具调用、引用和停止原因，再确认名单。 |
| 面试跟进 | 独立工作台按候选人准备面试题、评价和邮件草稿。 | 面试官记录反馈，招聘人员审核草稿并自行发送。 |

<details>
<summary>证据 Agent 的调用上限和故障处理</summary>

- 默认同时为 2 人查证、为 5 人评分。每人的证据检索最多 3 轮、6 次工具调用。工具限于当前候选人的只读搜索和覆盖率检查。
- 超时、连接错误、HTTP 429 或 5xx 按指数退避重试，含首次最多尝试 3 次。参数越界或重复调用时允许模型修正，最多 2 次。跨候选人检索和受保护属性查询会被阻断。
- 工具成功但未找到证据时标记 `insufficient_evidence`。轨迹保留工具名、参数、结果摘要、尝试次数、耗时、覆盖率和停止原因。

</details>

<details>
<summary>刷新页面、断线和恢复任务</summary>

`/workflow/run` 返回 HTTP 202 和唯一的 `thread_id`。后台执行匹配，浏览器通过 SSE 接收进度。事件流支持回放、心跳和 `Last-Event-ID` 续传。

`AsyncPostgresSaver` 把工作流检查点保存在 PostgreSQL。证据故障和名单审核可通过 `interrupt()` 暂停，提交决定后用 `Command(resume=...)` 继续。刷新后选择「恢复上次任务」可读取保存的状态。「开始新匹配」会建立新任务，原记录保留。

从 `/interviews/{jobId}/{candidateId}` 返回时，页面会带上岗位和任务编号，定位到原来的名单。通过导航重新进入「匹配与面试」时，需主动选择是否恢复。

</details>

## 接口速查

完整请求和响应格式见启动后的 [FastAPI 接口文档](http://127.0.0.1:8000/docs)。匹配时先调 `/workflow/screening` 看入围名单，再用 `/workflow/run` 启动。`limit` 控制显示人数，`0` 表示全部。指定评分上限 `scoring_limit`、按正文去重 `one_per_resume` 或补看 `pinned_ids` 时，请同时传回本轮预览的 `fingerprint`。资料或设置发生变化后需重新预览。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/workflow/screening` | 本地预览入围名单、同文分组、评分人数和资料指纹 |
| `POST` | `/workflow/screening/ai` | 按需复查临界人选，返回能核对原文的建议 |
| `POST` | `/workflow/run` | 传入 `job_id` 和 `limit`，返回 202 和 `thread_id` |
| `GET` | `/workflow/{thread_id}/events` | 通过 SSE 回放和推送进度、最终结果 |
| `POST` | `/workflow/{thread_id}/rerank` | 用已有分项生成待确认的新版本，保留原任务，不调用模型或改写评分表 |
| `POST` | `/workflow/{thread_id}/resume` | 确认或修改名单、处理证据故障。旧的 `reject` 请求返回 409，提示调整排名 |
| `GET` | `/workflow/{thread_id}/state` | 按任务编号读取已保存的状态和本轮结果 |

<details>
<summary>岗位与条件校准</summary>

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/jobs/extract` | 临时识别文件，不创建岗位 |
| `POST` | `/jobs/preview` | 生成整理稿和可选建议 |
| `POST` | `/jobs/options` | 手改整理稿后重新核对条件 |
| `POST` | `/jobs/impact` | 对照调整前后的必备项，可选返回变化名单 |
| `POST` | `/jobs/confirm` | 一次保存选中的文案、画像和条件 |
| `PATCH` | `/jobs/{job_id}/criteria` | 重新校准已解析的岗位 |
| `POST` | `/jobs/upload` | 上传岗位描述 |
| `POST` | `/jobs/{job_id}/parse` | 解析岗位要求 |
| `GET` | `/jobs/{job_id}` | 岗位详情 |
| `PATCH` | `/jobs/{job_id}` | 人工修改岗位名称并同步结构化 JD |
| `DELETE` | `/jobs/{job_id}` | 删除岗位 |
| `GET` | `/jobs/` | 岗位列表 |

</details>

<details>
<summary>简历和岗位评分</summary>

要查看某次匹配的历史名单，请用上面的任务状态接口。下面的岗位排名和详情读取业务评分记录。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/resumes/upload` | 上传简历文本 |
| `POST` | `/resumes/upload-file` | 上传 PDF/DOCX/TXT |
| `POST` | `/resumes/{candidate_id}/parse` | 解析简历并尝试建立向量索引 |
| `POST` | `/resumes/{candidate_id}/index` | 重建简历向量索引 |
| `PATCH` | `/resumes/{candidate_id}` | 人工修改姓名并同步结构化画像 |
| `GET` | `/resumes/{candidate_id}` | 候选人详情 |
| `DELETE` | `/resumes/{candidate_id}` | 删除候选人 |
| `GET` | `/resumes/` | 候选人列表 |
| `GET` | `/jobs/{job_id}/ranking` | 读取岗位排名，可用 `limit` 限制人数 |
| `GET` | `/jobs/{job_id}/candidates/{candidate_id}/detail` | 读取候选人详细评分 |

</details>

<details>
<summary>面试、评价和邮件</summary>

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/jobs/{job_id}/candidates/{candidate_id}/questions` | 生成面试问题 |
| `GET` | `/jobs/{job_id}/candidates/{candidate_id}/questions` | 获取问题列表 |
| `POST` | `/jobs/{job_id}/candidates/{candidate_id}/evaluate` | 提交面试评价 |
| `GET` | `/jobs/{job_id}/candidates/{candidate_id}/evaluation` | 获取评价 |
| `POST` | `/jobs/{job_id}/candidates/{candidate_id}/email-draft` | 生成邮件草稿 |
| `GET` | `/jobs/{job_id}/candidates/{candidate_id}/email-draft` | 获取草稿列表 |
| `POST` | `/email-drafts/{email_id}/approve` | 批准草稿，仅修改状态 |

</details>

<details>
<summary>服务状态与评测提示</summary>

以下 FastAPI 评测接口仅返回运行提示。评测中心通过 Next.js 的 [`GET /api/evaluation/dashboard?screening=1`](../frontend/pages/api/evaluation/dashboard.ts) 读取仓库里的合成快照。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/evaluation/report` | 返回评测脚本运行提示 |
| `GET` | `/evaluation/parsing` | 返回解析评测提示 |
| `GET` | `/evaluation/ranking` | 返回排名评测提示 |
| `GET` | `/evaluation/workflow` | 返回工作流评测提示 |
| `GET` | `/` | 服务名称、版本和文档地址 |

</details>

## 源码导航

| 从哪里看 | 相关文件 |
| --- | --- |
| 接口与工作流 | [FastAPI](../app/api/workflow.py) · [LangGraph](../app/graph/workflow.py) · [状态定义](../app/graph/state.py) |
| 初筛与评分 | [原文复查](../app/services/screening.py) · [条件识别](../app/services/skill_conditions.py) · [总分计算](../app/services/scoring.py) · [名单重排](../app/services/review_ranking.py) |
| 模型与检索 | [各环节 Agent](../app/agents/) · [证据检索](../app/agents/evidence_agent.py) · [模型配置](../app/utils/config.py) |
| 前端 | [Next.js 页面](../frontend/pages/) · [交互组件](../frontend/components/) · [API 调用](../frontend/services/api.ts) |
| 验证 | [评测脚本](../evaluation/) · [后端测试](../tests/) · [前端测试](../frontend/tests/) · [运行命令](setup.md#运行测试) |
