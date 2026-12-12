# HireFlow

基于 LangGraph 的多 Agent 招聘筛选与面试辅助系统。系统外层采用可控的
确定性 Workflow，在证据检索环节嵌入受控 ReAct Agent，通过原生 Tool Calling
动态查询候选人简历，并在证据故障与最终排名两个节点进入 Human-in-the-loop。
当前前端的匹配执行只有 `/workflow/run` 一个入口，工作流状态通过 PostgreSQL
checkpoint 持久化，可跨请求中断和恢复。耗时匹配由后台任务执行，浏览器通过
Server-Sent Events 接收真实阶段和候选人级进度。HR 确认最终名单后，每位入选
候选人通过独立面试工作台继续生成问题、记录评价和处理邮件草稿，避免把排名与
面试操作挤在同一个响应式页面中。

## 项目简介

HireFlow 模拟完整招聘流程：JD 分析 → 简历解析 → LangGraph 粗筛/证据检索/精排 → 人工确认名单 → 面试问题 → 面试评价 → 邮件草稿。

**核心亮点:**
- 8 个专业 Agent (JD/Resume/Evidence/Match/Ranking/Interview/Evaluation/Email)
- Bounded ReAct Evidence Agent: `reason → tools → observation → reason`，最多 3 轮
- 原生 Tool Calling: Qdrant 证据搜索 + 证据覆盖率检查，全轨迹可审计
- 分层容错: 临时错误指数退避、非法参数由 Agent 修正、安全错误立即阻断
- Agent 人工兜底: 重试 / 带警告继续 / 跳过失败候选人 / 终止本轮
- 初筛先核对技能标签、别名和项目原文。选“前 N 人”时，默认详细评分上限是 `max(3N, 15)`。可以先复查，再主动降低上限。选“全部”时默认保留所有已解析简历。
- 排名出来后可对照全部已评分的记录，按总分、项目、技术或经验重排，暂缓个别人选，或核对相同正文是否重复占位。新版本仍需人工确认。
- 岗位支持手动录入、截图和 PDF。可对比原文与 AI 整理稿，校准必备项、加分项、面试确认项，并预览调整会影响谁。
- 初筛复查可查看入围变化、补看临界人选。AI 需提供能在对应简历定位的原文，是否补看由招聘人员确认。
- 实时进度: POST 立即返回 thread_id，SSE 推送粗排、索引、Evidence、Match、Ranking 进度
- 真异步 LLM: 结构化输出使用 `ainvoke()`，Match 由 `asyncio.Semaphore(5)` 有界并发
- Evidence 有界并发: 默认同时处理 2 人，可通过环境变量调节并保护本地 LM Studio
- RAG 证据检索 (简历向量化 + Qdrant 语义搜索)
- LangGraph 单一匹配入口: `/workflow/run`，不保留旧的直连 Agent 编排路由
- 双层 Human-in-the-loop: `interrupt()` + `Command(resume=...)`
- 唯一 `thread_id` + `AsyncPostgresSaver`，页面刷新后可恢复 checkpoint
- LLM 本地/云端双模式 (一键切换)
- PDF/DOCX 文件上传 + 自动解析 + 自动命名
- 前端产品化体验: 岗位/候选人内联改名、Portal 详情弹窗、局部 loading、连续解析
- 独立面试工作台: 每位入选候选人使用专属动态路由，按“问题 → 评价 → 邮件”分步跟进
- 上下文返回: 从面试工作台返回名单页时，使用显式 job/thread 参数恢复本轮结果，不误加载其他历史任务
- LLM 稳定性兜底: 简历语义错位修复、匹配输出截断兜底评分
- 分层回归测试覆盖 SSE、有界并发、两阶段精排、interrupt/resume 与产品测评口径
- Next.js 前端 (HR/ATS 工作台风格)

## 试用岗位校准和初筛复查

1. 在“岗位管理”点“新建岗位”。可以只写“软件开发”，也能粘贴截图，或上传 PNG、JPG、文字或扫描版 PDF。文件最多 10 MB，图片最多 2400 万像素，PDF 最多 10 页，正文最多 2 万字。先核对识别文字，尤其是技术名和“优先”“无需”等词。
2. 点“AI 整理并对比”。左侧保留原文，右侧可编辑。比如选中 Python 再采用整理稿，下一步就能把它从加分项改成必备。保留原文会忽略这些建议。也可以直接点“用原文创建”，稍后再解析。
3. 确认哪些条件参与匹配，哪些留到面试。预演只核对已有简历里的文字线索。“待核实”表示信息不足或存在冲突。展开变化名单可以查看谁因此需要补问。保存前不会建岗，已保存的岗位也可在岗位页或匹配页重新校准。
4. 在“匹配与面试”选岗位，点“初筛复查”。可选的“AI 复查临界人选”只检查最多 6 份暂未入围的资料。选择补看时会显示谁让出名额，也能撤销。补看的人仍要经过证据检索、评分和人工确认。
5. 如果看到相同正文，先点“核对同文记录”。登记姓名可能不同。只有勾选“相同正文只占一个名额”时才让位。初筛时按本轮初筛顺序保留一条，允许手动换成同组另一条。不会删除或合并简历。
6. 在名单上方点“全部评分 · 调整排名”。查看第 N+1 名的分项和证据，尝试“项目优先”或“暂缓”。只要候选人或顺序有变化，就可以点“应用并核对名单”。通过“返回上一版”对比，原名单保留。已确认的任务也可以通过“恢复上次任务”打开。
7. 需要离线演示时，进入“评测中心”，点“同义表达”。在“只看标签”和“复查原文”之间切换，对照同一个人的原文和入围状态。标签来自合成数据，只用于事后对照。

**识别与数据范围**

文件由 API 所在机器识别。macOS 使用 Swift 和系统 Vision，需要可用的 Xcode 命令行工具。其他平台可安装带 `chi_sim` 和 `eng` 语言包的 Tesseract，后端 Docker 镜像已声明安装这两个包。修改 Dockerfile 后需重新构建 API 镜像。没有识别工具时仍可手工粘贴文字。

AI 整理仅向当前配置的模型提交岗位标题和正文。调用失败时会标明本地排版，用户仍可手动确认。初筛规则和条件预演在本地运行。主动请求 AI 复查时会发送岗位要求和有限的简历片段，会过滤常见联系方式并用临时编号代替姓名，但不保证完整匿名。云端模式下请先确认有权使用这些资料。原有的解析、匹配、面试等环节仍按各自的模型配置运行。

## 快速开始

### macOS一键启动

在项目根目录双击 **`启动HireFlow.command`**。它会激活或创建`hireflowagents`
环境、补齐依赖，启动Docker Desktop、PostgreSQL、Qdrant、所需LM Studio模型和
前后端，检查就绪后自动打开页面。重复双击会复用已运行的项目服务。
首次使用需要本机已安装Docker Desktop、Conda、Node.js及本地模式所需的LM Studio；
已有`.env`配置不会被覆盖，云端凭据仍使用自己的配置。
保持启动窗口开启；关闭窗口或按Ctrl+C只会停止该窗口本次新启动的前后端。
只关浏览器不会停止服务。PostgreSQL、Qdrant 和 LM Studio 会保留运行，已复用的进程也不会被启动窗口关闭。
使用 `./启动HireFlow.command --check` 可检查当前服务。`--detach` 会让新启动的前后端也留在后台。

如果其他项目正在使用 8000、6333 或 6334，可在根目录 `.env` 中设置独立端口。
下例保留页面地址 `http://127.0.0.1:3000`，只改变本机的后端和向量库端口。

```dotenv
HIREFLOW_API_PORT=18000
HIREFLOW_QDRANT_PORT=16333
HIREFLOW_QDRANT_GRPC_PORT=16334
QDRANT_URL=http://127.0.0.1:${HIREFLOW_QDRANT_PORT}
```

修改后重新双击启动。启动器会把新的 API 地址传给前端，Docker 内部端口和数据卷不变。
手动启动时，给 uvicorn 加上 `--port 18000`，并在前端目录使用 `NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:18000 npm run dev`。
运行输出存于被Git忽略的`.hireflow-run/runtime/`，不会创建开发日志文档。


### 1. 环境准备

```bash
conda activate hireflowagents
pip install -r requirements.txt
cp .env.example .env
# 编辑 .env: LLM_MODE=local 或 cloud, 填入 API Key
```

### 2. 启动数据库

```bash
docker compose up -d postgres qdrant        # 启动
docker ps --filter "name=hireflow"          # 确认
docker compose down                         # 停止
```

### 3. 启动后端 API

```bash
uvicorn app.main:app --reload               # → http://localhost:8000
open http://localhost:8000/docs             # API 文档
```

### 4. 启动前端

```bash
cd frontend && npm install                  # 首次
npm run dev                                 # → http://localhost:3000
```

### 5. CLI Demo

```bash
python -m app.cli demo                      # 内置示例数据
python -m app.cli run <JD.txt> <简历目录>    # 自定义数据
```

### 6. 产品测评

```bash
# 默认只跑离线合成冒烟样例，不调用模型
python evaluation/run_eval.py
# 低预算真实模型试跑：一个含 6 人的合成案例
python evaluation/run_eval.py --target llm --case-id insufficient
# 已保存结果可在人工复核后回放，不重复调用模型
python evaluation/run_rag_eval.py --target replay --predictions <报告目录>/predictions.jsonl --reviews <报告目录>/claim_reviews.jsonl
```

完整口径、数据标注、四组对照、真实工作流入口、结果与限制见
[logs/评测方法.md](logs/评测方法.md)。合成冒烟结果不表示真实招聘准确率。
原 `系统评估报告.ipynb` 是历史 proxy 演示，不作为新评测的正式入口。

### 6.1 可视化评测中心

在 `frontend` 目录执行 `npm run dev`，点击「评测中心」或访问 `http://localhost:3000/evaluation`。
页面读取仓库内的合成实验快照，无需启动业务 API、数据库或模型服务。

- **核对第 27 条原文**。简历只写了 Excel，模型却说候选人不会 Python。这条引用确实存在，但结论缺少依据。
- **查看算式**。同一组 6 份合成简历，修复前总分计算异常 6 份，修复后 0 份。可展开查看分项和风险扣分。
- **点击「同义表达」**。关键词初筛漏掉了 3 位预设合格者，可以直接对比岗位要求和简历。
- **方法与来源**。关键词实验覆盖 4 个场景、48 对资料。Codex 只复核了上述 6 人修复后的 57 条输出，25 条有依据。18 条引用中有 9 条能在本人简历里定位。这些数字没有经过独立招聘专家验证。

「证据核验」支持搜索编号、筛选并导出 JSONL。实验背景见 [证据核验结果](logs/证据核验结果.md)。

```bash
# 从保留的合成实验来源重建展示快照，不重调模型
python -m evaluation.publish_dashboard \
  --reviewed-report evaluation/published/sources/reviewed.json \
  --verification evaluation/published/verification.json
```

### 6.2 固定名额复查实验

```bash
python -m evaluation.screening_eval
# 检查差异后再更新独立的复查名单
python -m evaluation.screening_eval --publish
```

脚本读取公开的合成快照。每组分别运行历史关键词算法和当前复查规则，在同样的名额下统计预设合格者留住了多少人，并打乱输入 20 次检查稳定性。评测等级不传给排序算法。“同义表达”一组共 18 份，保留 15 份，留住的预设合格者由 0 人增至 3 人。这里只验证进入详细评分前的名单，不代表最终录用效果。

新名单写入 `evaluation/published/screening.json`。快照摘要、样本编号或名额不一致时，网页只显示原有关键词实验。旧的评测分数、下载文件和人工核验记录不变。

### 7. 测试

```bash
pytest tests/                               # 以实际输出为准
pytest tests/ -v                            # 详细
cd frontend && node --test tests/*.mjs       # 需使用支持直接加载 TypeScript 的 Node.js
```

## 系统 Agent

| Agent | 职责 | 输出 |
|---|---|---|
| JD Agent | 解析岗位描述 | 结构化 JD + 评分 Rubric |
| Resume Agent | 解析简历 | 候选人画像 (教育/技能/项目/经历) |
| Evidence Agent | 受控 ReAct + Tool Calling | 简历原文证据 + 覆盖率 + 工具审计轨迹 |
| Match Agent | 匹配评分 | 7 维度分数 + 证据 |
| Ranking Agent | 排序 | 排名表 + Shortlist + 解释 |
| Interview Agent | 面试问题 | 4 类定制化问题 (技术/项目/行为/风险) |
| Evaluation Agent | 面试评价 | 技术/沟通/问题解决 + 推荐建议 |
| Email Agent | 邮件草稿 | 面试邀请/拒信/跟进/下一轮 |

## Workflow 与 ReAct 的组合架构

HireFlow 没有让一个 Supervisor Agent 自由控制整个招聘过程。岗位/简历上传解析、
面试、评价和邮件是独立资源 API；核心匹配筛选则统一进入 LangGraph。招聘属于
高风险场景，因此图中的主流程由固定节点和条件边控制，只有需要动态查询的证据
检索阶段使用 ReAct。

```text
/workflow/run
      |
      | 202 Accepted: 立即返回 thread_id
      v
FastAPI 后台任务 --------------------> SSE /workflow/{thread_id}/events
      |                                      |
      |                                      v
      |                              前端实时阶段进度条
      v
读取 PostgreSQL 已解析 JD/候选人 --> 关键词召回池 max(3N, 15) --> 构建 initial state
                                                                   |
                                                                   v
JD Agent(复用画像) --> Resume Agent(复用画像) --> Resume Validation
                                  |
                                  v
                      Evidence ReAct Agent
                                  |
                 reason --> tool calling --> observation
                    ^                              |
                    |---------- 最多3轮 -----------|
                                  |
                    |-------------|----------------|
                    |成功         |证据不足         |技术失败
                    v             v                v
                Match Agent   标记人工复核    Evidence Intervention
             (召回池全部评分)                         |
                    |                              |
                    v                    重试/继续/跳过/终止
                Ranking Agent                       |
              (排序后截取 Top N)                    |
                    |-------------------------------|
                    v
                Human Review -- interrupt() --> 人工勾选名单
                                                |
                                      Command(resume=...)
                                                |
                                                v
                                               END
                                                |
                                                v
                             候选人独立面试工作台（主匹配图之外）
                                                |
                    Interview API --> Evaluation API --> Email Draft API
```

每次启动都会生成唯一 `thread_id`。`AsyncPostgresSaver` 在节点执行后保存 checkpoint；
前端保存 thread ID，可通过状态接口恢复证据审核或排名审核现场。审核完成后，页面只
展示最终入选候选人，未入选者不会解锁面试操作。每张入选候选人卡片提供独立的
“进入面试工作台”按钮，路由为 `/interviews/{jobId}/{candidateId}`；面试问题、
面试官反馈、结构化评价和邮件草稿都在候选人上下文内展示，不再根据屏幕宽度把
面试面板放到排名右侧或页面底部。

选择岗位时，如果浏览器保存了旧 thread，页面不会再自动灌入旧排名，而是显示
“恢复上次任务 / 开始新匹配”。新匹配只更新浏览器关联，不删除 PostgreSQL 历史
checkpoint。匹配运行期间，SSE 真实展示读取数据、关键词粗排、逐人索引检查、
Evidence、Match 和 Ranking；刷新后仍可使用 thread_id 主动恢复。

从独立工作台返回时会携带明确的 `returnJobId` 和 `returnThreadId`，名单页只在这个
显式返回场景自动恢复对应 checkpoint。用户从导航栏新进入“匹配与面试”时仍保持
干净状态，不会把旧排名当成新一轮结果展示。

### 为什么 67 分也可能没进前五

1. **初筛决定谁去详细评分。** 先在本机核对已解析简历。必备项占 70%，加分项占 30%。像“至少掌握 C/C++/Python/Go/Java 中一门”这样的明确选项，找到 Python 就记一次，多门也只记一次。算法和数据结构则逐项核对。Agent 开发经验要看项目线索。没找到的信息留给人核实。
2. **详细评分决定默认顺序。** 选前 5 默认最多评 15 人，只有 13 份就评 13 份。可在初筛复查中选最多 10 人或最多 5 人。少评可以节省检索和评分开销，也可能漏人。主动补看会换出其他记录，名额不增加。给评分模型的检索片段最多 3 段，先覆盖不同维度，再补同一维度的其他材料。
3. **前五与面试建议分开看。** 排序后先取前五，其中总分至少 65 分的记录默认勾选。比如第五名 70 分，第六名 67 分，后者达到建议线，仍在五个名额之外。HR 可以查看全部已评分的人，再决定是否调整。
4. **调整排名复用原分和证据。** 选分项时先看该项，同分看总分，再同分沿用评分列表顺序。暂缓后按顺序补位。勾选同文选项时，每组保留排名靠前的一条。正文仅去掉首尾空白再比较，空正文不分组。只有旧任务的材料指纹仍匹配，才能为它补算同文分组。
5. **修改条件需要重新匹配。** 调整排序不会读取新材料给人加分。新增简历、修改岗位、想补看从未评过的人时，用“新匹配设置”进入初筛复查。重新匹配前请确认本轮评分人数。

### Tool Calling 与重试边界

| 情况 | 处理方式 |
|---|---|
| Timeout、ConnectionError、HTTP 429/5xx | 原参数指数退避，总尝试 3 次 |
| candidate_id 省略、常见工具/字段别名、数字字符串 | 运行时注入或规范化后安全执行 |
| top_k 越界、重复 Tool Call 等不可安全兼容参数 | 作为 ToolMessage 返回，允许 Agent 改参数 |
| 工具正常但没有结果 | 标记 `insufficient_evidence`，不是系统错误 |
| 跨候选人检索、受保护属性查询 | 立即阻断，不自动重试 |
| 自动重试耗尽、模型连续非法调用 | 暂停并交给用户选择 |

完整 Tool Call 轨迹包含工具名、参数、轮数、尝试次数、耗时、Observation、
停止原因和证据覆盖率，但不会保存模型隐藏思维链。

## API 端点

### 岗位与简历
| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/jobs/extract` | 临时识别文件，不创建岗位 |
| `POST` | `/jobs/preview` | 生成整理稿和可选建议 |
| `POST` | `/jobs/options` | 手改整理稿后重新核对条件 |
| `POST` | `/jobs/impact` | 对照调整前后的必备项，可选返回变化名单 |
| `POST` | `/jobs/confirm` | 一次保存选中的文案、画像和条件 |
| `PATCH` | `/jobs/{job_id}/criteria` | 重新校准已解析的岗位 |
| `POST` | `/jobs/upload` | 上传岗位描述 |
| `POST` | `/jobs/{job_id}/parse` | JD Agent 解析 |
| `GET` | `/jobs/` | 岗位列表 |
| `GET` | `/jobs/{job_id}` | 岗位详情 |
| `PATCH` | `/jobs/{job_id}` | 人工修改岗位名称并同步结构化 JD |
| `DELETE` | `/jobs/{job_id}` | 删除岗位 |
| `POST` | `/resumes/upload` | 上传简历文本 |
| `POST` | `/resumes/upload-file` | 上传 PDF/DOCX/TXT |
| `POST` | `/resumes/{candidate_id}/parse` | Resume Agent 解析 (自动 RAG 索引) |
| `GET` | `/resumes/` | 候选人列表 |
| `GET` | `/resumes/{candidate_id}` | 候选人详情 |
| `PATCH` | `/resumes/{candidate_id}` | 人工修改姓名并同步结构化画像 |
| `DELETE` | `/resumes/{candidate_id}` | 删除候选人 |

### 匹配结果（只读）
| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/jobs/{job_id}/ranking?limit=N` | 排名结果 |
| `GET` | `/jobs/{job_id}/candidates/{candidate_id}/detail` | 详细评分 |

旧的 `POST /jobs/{job_id}/match` 已删除，避免普通 API 与 LangGraph 维护两套匹配编排。

### 面试、评价、邮件
| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/jobs/{job_id}/candidates/{candidate_id}/questions` | 生成面试问题 |
| `GET` | `/jobs/{job_id}/candidates/{candidate_id}/questions` | 获取问题列表 |
| `POST` | `/jobs/{job_id}/candidates/{candidate_id}/evaluate` | 提交面试评价 |
| `GET` | `/jobs/{job_id}/candidates/{candidate_id}/evaluation` | 获取评价 |
| `POST` | `/jobs/{job_id}/candidates/{candidate_id}/email-draft` | 生成邮件草稿 |
| `GET` | `/jobs/{job_id}/candidates/{candidate_id}/email-draft` | 获取草稿列表 |
| `POST` | `/email-drafts/{email_id}/approve` | 批准草稿 (不发送) |

### 工作流
| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/workflow/screening` | 只读预演，返回初筛名单、同文分组、评分人数和资料摘要值。限制人数用 `scoring_limit`，同文占一个名额用 `one_per_resume` |
| `POST` | `/workflow/screening/ai` | 对临界人选给出可核对的建议 |
| `POST` | `/workflow/run` | 传入 `job_id`/`limit`，返回 202 + thread_id 并启动后台工作流 |
| `GET` | `/workflow/{thread_id}/events` | SSE 回放并推送真实阶段进度和最终响应 |
| `POST` | `/workflow/{thread_id}/rerank` | 按保存的分项验证预览，创建独立待确认版本。不会重新调用模型或写入评分表 |
| `POST` | `/workflow/{thread_id}/resume` | 确认勾选、修改面试名单或处理证据故障。旧 `reject` 返回 409 并提示调整排名 |
| `GET` | `/workflow/{thread_id}/state` | 从 PostgreSQL checkpoint 查询状态 |

## 技术栈

| 层级 | 技术 |
|---|---|
| 后端 | Python 3.11, FastAPI, LangGraph, LangChain |
| LLM 本地 | LM Studio + hermes-3-llama-3.1-8b |
| LLM 云端 | DeepSeek API + deepseek-v4-flash |
| Embedding | text-embedding-qwen3-embedding-4b (2560维) |
| 数据库 | PostgreSQL 16 (业务数据 + LangGraph checkpoint) |
| 向量库 | Qdrant |
| 前端 | Next.js 14 + TypeScript + Tailwind CSS |
| 测试 | pytest (85 tests), SQLite/InMemorySaver, FastAPI TestClient |
| 配置 | Pydantic Settings + .env |
| 部署 | Docker Compose |

## 项目结构

```
HireFlowAgents/
├── app/
│   ├── main.py              # FastAPI 入口
│   ├── cli.py               # CLI Demo
│   ├── api/                  # 6 个路由 (jobs/resumes/matching/interview/evaluation/workflow)
│   ├── agents/               # 8 个 Agent，含受控 ReAct Evidence Agent
│   ├── graph/                # LangGraph (state/nodes/workflow + HITL)
│   ├── schemas/              # Pydantic 模型
│   ├── services/             # 7 个服务 (含 matching 前置检查与索引自愈)
│   ├── database/             # ORM + CRUD (7 表)
│   └── utils/                # config + logger
├── frontend/                 # Next.js（Dashboard/岗位/简历/匹配/候选人面试工作台）
│   ├── components/           # 公共组件 + InterviewWorkspace
│   └── pages/interviews/     # /interviews/[jobId]/[candidateId] 动态路由
├── evaluation/               # Notebook + 评估脚本 + reports
├── tests/                    # 85 tests (Agent/HITL/SSE/异步并发/两阶段精排/安全/RAG/API/E2E)
├── data/                     # 测试数据
├── logs/                     # 项目文档 + 开发日志
├── Dockerfile
├── docker-compose.yml
└── requirements.txt
```

## 安全与合规

- Agent 只生成建议/草稿，不做最终决定
- 排名必须经过 LangGraph interrupt 人工确认，确认前不会解锁面试操作
- Evidence Agent 仅拥有当前候选人的只读检索工具，跨候选人调用立即阻断
- 年龄、性别、民族、婚姻、宗教等受保护属性禁止进入检索与评分
- `requires_human_review` / `requires_human_approval` = true
- 邮件 `status="draft"`，审核只改状态，不发送
- 不编造时间/地点/薪资/录用承诺
- API Key 从 `.env` 读取，不硬编码
- 当前 API 尚未实现登录、RBAC 和多租户隔离，只适合受控本地/内网演示；完成鉴权前不要直接暴露到公网

## 稳定性设计

- Resume Agent: 姓名、邮箱、电话、教育、项目、技能优先从原文规则解析，LLM 输出作为补充，避免章节标题或乱码进入画像。
- Match Agent: `call_llm_structured()` 使用真正异步 `ainvoke()`；召回池由 `asyncio.Semaphore(5)` 有界并发执行七维评分，不再为每名候选人创建线程和事件循环；单人失败仍返回规则兜底评分。
- Evidence Agent: 最大 3 轮、6 次 Tool Call；候选人 ID 由可信运行时注入，常见本地模型参数别名先规范化；临时错误指数退避，不可兼容参数允许模型修正两次，重试耗尽后进入人工选择。
- Evidence 批处理: 默认并发 2 人并保持粗排输入顺序；每完成一人立即发布真实进度，避免串行处理 15 人，同时控制本地模型显存与请求压力。
- RAG 索引健康检查: 匹配前检查每位候选人的 Qdrant 向量；缺失时从 PostgreSQL 简历原文自动重建，重建失败明确提示服务配置，不再误报“证据不足”。
- Qdrant 写入: Embedding 由 OpenAI 兼容接口生成后直接使用 QdrantClient upsert，不构造新版已禁止的 `embedding=None` LangChain 包装对象。
- Agent 审计: 保存 Tool Call、Observation 摘要、尝试次数、耗时、覆盖率和停止原因，不记录隐藏 CoT。
- 工作流持久化: 每次运行生成唯一 thread_id，使用 AsyncPostgresSaver 保存 checkpoint，并通过 Command(resume=...) 恢复。
- 单一编排入口: 匹配执行只允许 `/workflow/run`；OpenAPI 测试断言旧 `/jobs/{job_id}/match` 不存在。
- 前端交互: 简历解析使用单卡片 loading + 后台同步，连续解析多个候选人时页面不会白屏。
- 人工命名: 岗位和候选人都支持卡片内联改名，并同步结构化画像；重新解析不会覆盖人工岗位名。
- 详情弹层: Agent 轨迹点击后在大弹窗展示；详细评分使用 React Portal 脱离页面动画定位上下文，打开时始终从弹窗顶部开始并只滚动弹窗内容。
- 人审结果: 审核期间展示完整排名供 HR 比较；确认后只保留最终面试名单，其他候选人隐藏且无法进入面试流程。
- 独立面试工作台: 名单卡片使用明确按钮进入候选人专属动态路由；问题、评价和邮件草稿并行加载，操作有防重复提交锁，详细评分在工作台弹窗中查看。
- 返回上下文: 工作台返回链接携带本轮 job/thread；名单页只按显式参数恢复对应 checkpoint，普通导航进入不会自动显示旧结果。
- 后台进度: `/workflow/run` 和 `/resume` 都先返回轻量任务信息，再通过 SSE 推送真实进度；事件支持回放、心跳和 Last-Event-ID 断线续传。
- 历史任务: 选择岗位时不自动恢复旧结果，必须由用户明确选择恢复 checkpoint 或创建新 thread。

## 常用命令

```bash
conda activate hireflowagents
docker compose up -d postgres qdrant
uvicorn app.main:app --reload
cd frontend && npm run dev
python -m app.cli demo
pytest tests/
```
