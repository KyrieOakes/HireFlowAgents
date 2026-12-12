# 运行指南

[返回首页](../README.md) · [模型配置](#模型配置) · [手动启动](#手动启动) · [排查启动问题](#排查启动问题) · [运行测试](#运行测试) · [复现评测](#复现评测)

如果只想浏览合成实验，按首页的[快速开始](../README.md#快速开始)启动前端即可。以下步骤用于运行完整的招聘工作台。

## 模型配置

从项目根目录准备配置文件。已有 `.env` 时保留原配置。

```bash
test -f .env || cp .env.example .env
```

HireFlow 分别配置文本模型和向量模型。前者解析岗位、分析简历并提供评分建议，后者为原文检索生成向量。

| 使用方式 | 在 `.env` 中配置 |
| --- | --- |
| 两个模型都在本地 | 保持 `LLM_MODE=local` 和 `EMBEDDING_MODE=local`。在 LM Studio 下载与 `LLM_LOCAL_MODEL`、`EMBEDDING_LOCAL_MODEL` 对应的模型。 |
| 云端文本模型 + 本地向量模型 | 设置 `LLM_MODE=cloud`，填写 `LLM_CLOUD_BASE_URL`、`LLM_CLOUD_MODEL`、`LLM_CLOUD_API_KEY`。保留 `EMBEDDING_MODE=local`，本机仍需运行向量模型。 |
| 向量模型也在云端 | 另设 `EMBEDDING_MODE=cloud`，填写 `EMBEDDING_CLOUD_*`。先确认所选服务提供兼容的向量接口，输出维度与[项目配置](../app/utils/config.py)一致。 |

密钥只放在本机 `.env`。可参考[环境变量模板](../.env.example)。上传真实材料前，请确认模型服务和数据使用范围。当前 API 缺少登录、角色权限和租户隔离，请勿直接暴露到公网。

## macOS 一键启动

准备 Conda、Node.js 和 Docker Desktop。使用本地模型时，在 LM Studio 中启用 `lms` 命令行工具。双击项目根目录的 [启动HireFlow.command](../启动HireFlow.command)。

启动器会准备 `hireflowagents` 环境和依赖，启动 PostgreSQL、Qdrant 与前后端，检查本地模型，最后打开[工作台](http://127.0.0.1:3000)。云端配置只检查凭据是否填写，启动成功并不保证云端推理可用。

| 操作 | 结果 |
| --- | --- |
| 只关闭浏览器 | 服务继续运行。 |
| 在启动窗口按 `Ctrl+C` 或关闭窗口 | 停止这次新启动的前后端。已复用的进程、PostgreSQL、Qdrant 和 LM Studio 保持运行。 |
| `./启动HireFlow.command --detach` | 启动后让前后端在后台运行。 |
| `./启动HireFlow.command --check` | 查看当前服务状态，不发起模型推理。 |

## 手动启动

两个终端都从项目根目录开始。先启动 Docker 和所需的本地模型服务。

**终端一 · 数据库和 API**

```bash
# 已有 hireflowagents 环境时跳过第一行
conda create -n hireflowagents python=3.11 -y
conda activate hireflowagents
python -m pip install -r requirements.txt
docker compose up -d postgres qdrant
docker compose ps
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

**终端二 · 前端**

```bash
cd frontend
npm ci
npm run dev
```

打开[工作台](http://localhost:3000)或 [FastAPI 接口文档](http://127.0.0.1:8000/docs)。要停止手动启动的前后端，在对应终端按 `Ctrl+C`。如需暂停两个存储服务，在项目根目录运行 `docker compose stop postgres qdrant`。

<details>
<summary>命令行演示</summary>

[命令行入口](../app/cli.py)可单独运行岗位解析、简历解析、评分和排名。它会访问配置的数据库和模型，建议使用独立测试环境。要体验证据复核和人工确认，请使用网页。

```bash
python -m app.cli demo
python -m app.cli run ./JD.txt ./resumes
```

</details>

## 排查启动问题

| 现象 | 优先检查 |
| --- | --- |
| PostgreSQL 或 Qdrant 启动失败 | 运行 `docker compose ps`，查看 `.hireflow-run/runtime/setup.log`。检查 Docker 是否就绪、端口是否被其他项目占用。 |
| 页面能打开，解析或检索失败 | 分别检查文本模型和向量模型的模式、服务地址和模型名。向量维度还需与索引一致。 |
| 截图或扫描版岗位 PDF 无法识别 | macOS 需要可用的 Xcode 命令行工具和系统 Vision。其他平台可安装带 `chi_sim` 和 `eng` 的 Tesseract，也可改为粘贴文字。 |
| 修改岗位后看到旧结果 | 「恢复上次任务」读取原记录。要使用新条件，点「开始新匹配」。 |

<details>
<summary>修改后端和向量库端口</summary>

在项目根目录的 `.env` 中设置以下变量。页面仍使用 3000 端口，Docker 内部端口和数据卷不变。

```dotenv
HIREFLOW_API_PORT=18000
HIREFLOW_QDRANT_PORT=16333
HIREFLOW_QDRANT_GRPC_PORT=16334
QDRANT_URL=http://127.0.0.1:${HIREFLOW_QDRANT_PORT}
```

重新启动服务。macOS 启动器会把新 API 地址传给前端。手动启动时将 uvicorn 的端口改为 `--port 18000`，并在 `frontend` 中使用 `NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:18000 npm run dev`。

</details>

## 运行测试

在项目根目录激活 Python 环境，确保已安装前端依赖。前端测试直接导入 TypeScript，请使用支持此功能的 Node.js 版本。

```bash
conda activate hireflowagents
python -m pytest -q tests
cd frontend
node --test tests/*.test.mjs
npm run build
```

只改名单逻辑时，可先检查[后端复核用例](../tests/test_review_order.py)和[前端预览用例](../frontend/tests/review.test.mjs)。

## 复现评测

在项目根目录运行。以下两条命令使用合成数据，不调用模型。

```bash
python evaluation/run_eval.py
python -m evaluation.screening_eval
```

第一条运行关键词基线。第二条在相同名额下比较标签初筛和原文复查，每组打乱输入顺序 20 次。预设等级只用来核对结果。页面读取[原始快照](../evaluation/published/dashboard.json)和[复查名单](../evaluation/published/screening.json)，两份数据不匹配时仅展示原始结果。

<details>
<summary>调用真实模型、回放预测和更新快照</summary>

**真实模型试跑**会使用当前配置的模型，可能产生费用。下面的案例包含 6 份合成简历。

```bash
python evaluation/run_eval.py --target llm --case-id insufficient
```

**回放已有预测**需要同次实验的预测和复核文件。将示例路径替换为实际文件路径。

```bash
python evaluation/run_rag_eval.py --target replay \
  --predictions ./report/predictions.jsonl \
  --reviews ./report/claim_reviews.jsonl
```

**更新发布文件**会改写仓库内的合成快照和复查名单。确认来源后执行，并用 `git diff` 核对变化。真实简历和逐例业务报告留在本机。

```bash
python -m evaluation.publish_dashboard \
  --reviewed-report evaluation/published/sources/reviewed.json \
  --verification evaluation/published/verification.json
python -m evaluation.screening_eval --publish
```

</details>

实验范围和已知限制见[评测方法](../logs/评测方法.md)与[证据核验记录](../logs/证据核验结果.md)。
