"""本机一键启动器：复用已有服务，按依赖顺序启动Docker、模型、后端和前端。"""

from __future__ import annotations

import argparse
import fcntl
import importlib.metadata
import json
import logging
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import time
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / ".hireflow-run"
LOGS = STATE / "runtime"
FRONTEND = "http://127.0.0.1:3000"
LOGGER = logging.getLogger("hireflow.launcher")


class LaunchError(RuntimeError):
    """用明确的中文说明未完成的启动步骤，避免把部分启动误报为全部成功。"""


class Launcher:
    """管理本轮创建的子进程；已存在的服务永远不纳入本轮清理。"""

    def __init__(self, root: Path = ROOT):
        self.root = root
        self.logs = root / ".hireflow-run/runtime"
        self.logs.mkdir(parents=True, exist_ok=True)
        self.children: list[subprocess.Popen] = []
        self.warnings: list[str] = []
        self.env = os.environ.copy()
        self.api_port = 8000
        self.qdrant_port = 6333
        self.grpc_port = 6334
        self.compose = ["docker", "compose", "-f", str(root / "docker-compose.yml")]

    @property
    def backend(self) -> str:
        """前端、API 探测和终端提示始终使用本轮启动的地址。"""
        return f"http://127.0.0.1:{self.api_port}"

    def configure_ports(self):
        """补齐依赖后读取本机端口，沿用 Docker Compose 的环境变量优先级。"""
        from dotenv import dotenv_values

        config = dotenv_values(self.root / ".env")

        def port(key: str, default: int) -> int:
            """仅允许有效端口号，空值与 Compose 一样回退到默认值。"""
            raw = self.env.get(key, config.get(key)) or str(default)
            if not raw.isascii() or not raw.isdecimal() or len(raw) > 5 or not 1 <= int(raw) <= 65535:
                raise LaunchError(f"{key} 应为 1 到 65535 的端口号，请检查 .env")
            self.env[key] = str(int(raw))
            return int(raw)

        self.api_port = port("HIREFLOW_API_PORT", 8000)
        self.qdrant_port = port("HIREFLOW_QDRANT_PORT", 6333)
        self.grpc_port = port("HIREFLOW_QDRANT_GRPC_PORT", 6334)
        if len({self.api_port, self.qdrant_port, self.grpc_port, 3000, 5432}) != 5:
            raise LaunchError("端口配置冲突，请检查 .env 中的 HIREFLOW_*_PORT，避开 3000 和 5432。")
        # 旧版 .env 可能仍写着 localhost:6333。只同步本地地址，保留显式远端配置。
        url = self.env.get("QDRANT_URL") or config.get("QDRANT_URL") or "http://localhost:6333"
        if urlsplit(url).hostname in {"localhost", "127.0.0.1", "::1"}:
            self.env["QDRANT_URL"] = f"http://127.0.0.1:{self.qdrant_port}"

    def qdrant_ready(self) -> bool:
        """先验证宿主机映射属于本项目，避免将其他项目的 Qdrant 误报为已就绪。"""
        if not self.owns_mapping("qdrant", 6333, self.qdrant_port):
            return False
        data = self.json_url(f"http://127.0.0.1:{self.qdrant_port}/")
        return data.get("title") == "qdrant - vector search engine"

    def owns_mapping(self, service: str, internal: int, external: int) -> bool:
        """按 Compose 服务名查映射，兼容 IPv4、IPv6 和只绑定回环地址的情况。"""
        try:
            mapping = self.output([*self.compose, "port", service, str(internal)])
        except LaunchError:
            return False
        return any(line.strip().endswith(f":{external}") for line in mapping.splitlines())

    def run(self, args: list[str], label: str, timeout: float = 180) -> str:
        """执行不包含凭据的命令，输出写日志，耗时较长时持续显示进度。"""
        LOGGER.info("%s", label)
        with (self.logs / "setup.log").open("a") as log:
            process = subprocess.Popen(args, cwd=self.root, env=self.env, stdout=log,
                                       stderr=subprocess.STDOUT, start_new_session=True)
            started, last_notice = time.monotonic(), time.monotonic()
            try:
                while process.poll() is None:
                    if time.monotonic() - started > timeout:
                        raise LaunchError(f"{label}超时，请查看 {self.logs / 'setup.log'}")
                    if time.monotonic() - last_notice >= 15:
                        LOGGER.info("%s，仍在进行…", label)
                        last_notice = time.monotonic()
                    time.sleep(.5)
                if process.returncode:
                    raise LaunchError(f"{label}失败，请查看 {self.logs / 'setup.log'}")
            finally:
                # 退出或中断时只终止本轮创建的命令进程组，不影响已运行的服务。
                if process.poll() is None:
                    os.killpg(process.pid, signal.SIGTERM)
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait()
        return label

    def output(self, args: list[str], timeout: float = 10) -> str:
        """安静读取工具的结构化状态，不向终端打印环境变量或API Key。"""
        result = subprocess.run(args, cwd=self.root, env=self.env, capture_output=True,
                                text=True, timeout=timeout)
        if result.returncode:
            raise LaunchError(f"读取 {args[0]} 状态失败")
        return result.stdout

    @staticmethod
    def json_url(url: str, payload: dict | None = None, key: str = "", timeout: float = 5):
        """读取健康状态，或用固定测试文本探测本地Embedding；不提交简历。"""
        headers = {"Content-Type": "application/json"}
        if key:
            headers["Authorization"] = f"Bearer {key}"
        request = Request(url, data=json.dumps(payload).encode() if payload is not None else None,
                          headers=headers)
        with urlopen(request, timeout=timeout) as response:
            return json.load(response)

    @staticmethod
    def port_open(port: int) -> bool:
        """连接本机端口，区分未启动和已被其他程序占用。"""
        with socket.socket() as connection:
            connection.settimeout(.5)
            return connection.connect_ex(("127.0.0.1", port)) == 0

    def project_listener(self, port: int, expected: Path) -> bool:
        """通过监听进程的工作目录识别本项目，防止误复用其他项目的端口。"""
        try:
            pids = self.output(["lsof", "-nP", "-t", f"-iTCP:{port}", "-sTCP:LISTEN"]).split()
            return any(f"n{expected.resolve()}" in self.output(
                ["lsof", "-a", "-p", pid, "-d", "cwd", "-Fn"]).splitlines() for pid in pids)
        except (LaunchError, subprocess.TimeoutExpired):
            return False

    def wait(self, label: str, predicate, timeout: float, child=None):
        """等待真实就绪状态，而不是靠固定sleep假定服务启动成功。"""
        deadline, last_notice = time.monotonic() + timeout, time.monotonic()
        while time.monotonic() < deadline:
            if child is not None and child.poll() is not None:
                raise LaunchError(f"{label}提前退出，请查看 {self.logs}")
            try:
                if predicate():
                    LOGGER.info("✓ %s已就绪", label)
                    return
            except (OSError, ValueError, LaunchError, subprocess.TimeoutExpired):
                pass
            if time.monotonic() - last_notice >= 15:
                LOGGER.info("正在等待%s…", label)
                last_notice = time.monotonic()
            time.sleep(1)
        raise LaunchError(f"等待{label}超时，请查看 {self.logs}")

    def dependencies(self):
        """缺少Python依赖时安装requirements；已有可用环境不做无关升级。"""
        for command in ("docker", "node", "npm", "lsof"):
            if not shutil.which(command):
                raise LaunchError(f"没有找到 {command}；请先安装Docker Desktop、Node.js及命令行工具。")
        try:
            from pip._vendor.packaging.requirements import Requirement
        except ImportError:
            self.run([sys.executable, "-m", "ensurepip"], "准备pip")
            from pip._vendor.packaging.requirements import Requirement
        missing = []
        for line in (self.root / "requirements.txt").read_text().splitlines():
            text = line.split("#", 1)[0].strip()
            if not text:
                continue
            requirement = Requirement(text)
            try:
                if importlib.metadata.version(requirement.name) not in requirement.specifier:
                    missing.append(requirement.name)
            except importlib.metadata.PackageNotFoundError:
                missing.append(requirement.name)
        if missing:
            self.run([sys.executable, "-m", "pip", "install", "-r", "requirements.txt"],
                     "首次安装或补齐Python依赖", timeout=1800)
        else:
            LOGGER.info("✓ Python依赖已齐备")
        # npm自身校验实际安装版本，缺失或失配时按锁文件安装。
        packages = subprocess.run(["npm", "ls", "--depth=0", "--json"], cwd=self.root / "frontend",
                                  env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if packages.returncode:
            self.run(["npm", "--prefix", str(self.root / "frontend"), "ci"],
                     "首次安装或补齐前端依赖", timeout=1200)
        else:
            LOGGER.info("✓ 前端依赖已齐备")
        env_file = self.root / ".env"
        if not env_file.exists():
            # 仅首次复制模板，绝不覆盖用户已配置的云端密钥和模型选择。
            shutil.copyfile(self.root / ".env.example", env_file)
            LOGGER.info("已从模板创建.env；模型凭据需按实际情况填写。")

    def docker_ready(self) -> bool:
        """同时确认Docker Engine及Compose可用，避免只看到桌面应用便算成功。"""
        self.output(["docker", "info", "--format", "{{.ServerVersion}}"], timeout=5)
        self.output(["docker", "compose", "version"], timeout=5)
        return True

    def start_storage(self):
        """拉起Docker Desktop和持久化数据库，不重建或清空已有数据卷。"""
        try:
            self.docker_ready()
        except (LaunchError, OSError, subprocess.TimeoutExpired):
            if not Path("/Applications/Docker.app").exists():
                raise LaunchError("请先安装Docker Desktop并完成首次初始化。")
            self.run(["open", "-a", "Docker"], "启动Docker Desktop", timeout=15)
            self.wait("Docker Engine", self.docker_ready, 180)
        # 第二次启动可以复用本项目容器，不能误用其他项目占用的同名服务。
        for host_port, internal, key in (
            (self.qdrant_port, 6333, "HIREFLOW_QDRANT_PORT"),
            (self.grpc_port, 6334, "HIREFLOW_QDRANT_GRPC_PORT"),
        ):
            if self.port_open(host_port) and not self.owns_mapping("qdrant", internal, host_port):
                raise LaunchError(f"Qdrant 的 {host_port} 端口已被占用，请在 .env 修改 {key} 后重新双击。")
        self.run([*self.compose, "up", "-d", "postgres", "qdrant"], "启动PostgreSQL和Qdrant", timeout=600)
        self.wait("PostgreSQL", lambda: bool(self.output(
            [*self.compose, "exec", "-T", "postgres", "pg_isready", "-U", "hireflow", "-d", "hireflow"])), 90)
        self.wait("Qdrant", self.qdrant_ready, 90)

    def ensure_local_model(self, model: str, base_url: str):
        """按配置加载已经下载的本地模型；不自动下载大型模型或替换模型。"""
        parsed = urlsplit(base_url)
        if parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
            self.json_url(base_url.rstrip("/") + "/models")
            return
        lms = shutil.which("lms")
        if not lms:
            raise LaunchError("本地模式需要LM Studio命令行lms，请在LM Studio中启用CLI。")
        try:
            self.json_url(base_url.rstrip("/") + "/models")
        except (OSError, ValueError):
            self.run(["open", "-a", "LM Studio"], "启动LM Studio", timeout=15)
            self.run([lms, "server", "start", "--port", str(parsed.port or 1234), "--bind", "127.0.0.1"],
                     "启动本地模型API", timeout=90)
            self.wait("本地模型API", lambda: self.json_url(base_url.rstrip("/") + "/models"), 60)
        loaded = json.loads(self.output([lms, "ps", "--json"]))
        if any(row.get("identifier") == model for row in loaded):
            LOGGER.info("✓ 本地模型 %s 已加载", model)
            return
        available = json.loads(self.output([lms, "ls", "--json"]))
        match = next((row for row in available if model in {row.get("modelKey"), row.get("path"), row.get("indexedModelIdentifier")}), None)
        if match is None:
            raise LaunchError(f"LM Studio尚未下载配置中的模型：{model}")
        self.run([lms, "load", match["modelKey"], "--identifier", model, "--yes"],
                 f"加载本地模型 {model}", timeout=300)

    def models(self):
        """核对云端配置并启动所需本地模型，模型异常以降级状态展示。"""
        sys.path.insert(0, str(self.root))
        from app.utils.config import settings
        for name, config in (("LLM", settings.llm), ("Embedding", settings.embedding)):
            try:
                if config.mode == "cloud":
                    if not config.cloud_api_key or config.cloud_api_key.startswith("your-"):
                        raise LaunchError(f"{name}云端API Key尚未配置，请编辑项目.env")
                    LOGGER.info("✓ %s云端凭据已配置（启动时不发起云端推理）", name)
                else:
                    self.ensure_local_model(config.local_model, config.local_base_url)
                    if name == "Embedding":
                        response = self.json_url(config.local_base_url.rstrip("/") + "/embeddings",
                                                 {"model": config.local_model, "input": "HireFlow startup check"},
                                                 config.local_api_key, timeout=90)
                        length = len(response["data"][0]["embedding"])
                        if length != settings.embedding.dimension:
                            raise LaunchError(f"Embedding返回{length}维，与配置{settings.embedding.dimension}维不一致")
                        LOGGER.info("✓ Embedding固定文本探测通过，维度 %s", length)
            except (LaunchError, OSError, ValueError, KeyError, IndexError, subprocess.TimeoutExpired) as error:
                # 自定义错误不含凭据；其他服务错误只给出排障方向，不打印响应体。
                reason = str(error) if isinstance(error, LaunchError) else f"{name}模型未就绪，请检查.env、LM Studio及setup.log。"
                self.warnings.append(reason)
                LOGGER.warning("⚠ %s", reason)

    def spawn(self, args: list[str], directory: Path, logfile: str):
        """给前后端各建独立进程组，使关闭窗口时只回收本轮子进程。"""
        with (self.logs / logfile).open("a") as stream:
            child = subprocess.Popen(args, cwd=directory, env=self.env, stdout=stream,
                                     stderr=subprocess.STDOUT, start_new_session=True)
        self.children.append(child)
        return child

    def start_backend(self):
        """复用本项目后端，或启动Uvicorn并等待健康接口及真实数据库查询。"""
        def healthy():
            return self.json_url(self.backend + "/").get("api") == "HireFlow"
        if self.port_open(self.api_port):
            # 兼容手动启动的本项目API；其他占用者绝不会被杀掉或替换。
            local = self.project_listener(self.api_port, self.root)
            container = self.owns_mapping("api", 8000, self.api_port)
            if not (local or container) or not healthy():
                raise LaunchError(f"{self.api_port}端口已被其他程序占用，请在 .env 修改 HIREFLOW_API_PORT 后重新双击。")
            LOGGER.info("✓ 复用已有HireFlow后端")
        else:
            child = self.spawn([sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(self.api_port)], self.root, "backend.log")
            self.wait("后端API", healthy, 90, child)
        # GET只读查询验证数据库可达，不运行匹配、发送邮件或改写业务数据。
        self.json_url(self.backend + "/jobs/")
        LOGGER.info("✓ 后端数据库查询通过")

    def start_frontend(self):
        """复用本项目页面，或以开发模式启动以直接反映当前代码。"""
        def healthy():
            return self.json_url(FRONTEND + "/api/evaluation/dashboard").get("schema_version") == "1.1"
        if self.port_open(3000):
            if not self.project_listener(3000, self.root / "frontend"):
                raise LaunchError("3000端口已被其他项目占用，请关闭占用者后重新双击。")
            self.wait("已有前端", healthy, 90)
            LOGGER.info("✓ 复用已有HireFlow前端")
        else:
            self.env["NEXT_PUBLIC_API_BASE_URL"] = self.backend
            child = self.spawn(["npm", "run", "dev", "--", "--hostname", "127.0.0.1", "--port", "3000"], self.root / "frontend", "frontend.log")
            self.wait("前端页面", healthy, 120, child)

    def cleanup(self):
        """仅关闭本轮新建的前后端进程组，保留复用的服务和共享Docker/模型。"""
        for child in self.children:
            if child.poll() is None:
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                    child.wait(timeout=10)
                except ProcessLookupError:
                    pass
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
        self.children.clear()

    def check(self) -> bool:
        """只读诊断当前服务，不安装依赖、不启动进程、不调用模型推理。"""
        checks = {}
        for name, probe in {
            "Docker": self.docker_ready,
            "PostgreSQL": lambda: self.output([*self.compose, "exec", "-T", "postgres", "pg_isready", "-U", "hireflow", "-d", "hireflow"]),
            "Qdrant": self.qdrant_ready,
            "后端": lambda: self.json_url(self.backend + "/").get("api") == "HireFlow",
            "前端": lambda: self.json_url(FRONTEND + "/api/evaluation/dashboard").get("schema_version") == "1.1",
        }.items():
            try:
                checks[name] = bool(probe())
            except (OSError, ValueError, LaunchError, subprocess.TimeoutExpired):
                checks[name] = False
        for name, okay in checks.items():
            LOGGER.info("%s %s", "✓" if okay else "✗", name)
        return all(checks.values())


def main():
    """双击时监督本轮服务；--detach供终端后台启动，--check供只读排障。"""
    parser = argparse.ArgumentParser(description="HireFlow一键启动")
    parser.add_argument("--check", action="store_true", help="只读检查服务状态")
    parser.add_argument("--detach", action="store_true", help="启动完成后退出启动器，前后端保持后台运行")
    parser.add_argument("--no-browser", action="store_true", help="不自动打开浏览器")
    args = parser.parse_args()
    LOGS.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(message)s", handlers=[logging.StreamHandler(sys.stdout), logging.FileHandler(LOGS / "launcher.log", encoding="utf-8")])
    launcher = Launcher()
    if args.check:
        try:
            launcher.configure_ports()
        except (LaunchError, ImportError) as error:
            LOGGER.error("端口配置读取失败：%s", error)
            return 1
        return 0 if launcher.check() else 1
    STATE.mkdir(exist_ok=True)
    # advisory lock由操作系统随进程退出释放；不会留下阻塞下次启动的过期锁。
    with (STATE / "launcher.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            LOGGER.info("已有启动窗口正在运行，复用该窗口。")
            if not args.no_browser:
                try:
                    if launcher.json_url(FRONTEND + "/api/evaluation/dashboard").get("schema_version") == "1.1":
                        subprocess.run(["open", FRONTEND], check=False)
                except (OSError, ValueError):
                    LOGGER.info("首次启动尚在进行，请查看已有窗口。")
            return 0
        def request_stop(*_):
            """关闭终端或收到终止信号时，进入统一的子进程回收流程。"""
            raise KeyboardInterrupt
        signal.signal(signal.SIGTERM, request_stop)
        signal.signal(signal.SIGHUP, request_stop)
        detached = False
        try:
            LOGGER.info("番茄，正在启动HireFlow…\n日志目录：%s", LOGS)
            launcher.dependencies()
            launcher.configure_ports()
            launcher.start_storage()
            launcher.models()
            launcher.start_backend()
            launcher.start_frontend()
            LOGGER.info("\n%s\n项目页面：%s\n评测中心：%s/evaluation\nAPI文档：%s/docs", "服务已启动；模型尚需检查。" if launcher.warnings else "✓ HireFlow已就绪", FRONTEND, FRONTEND, launcher.backend)
            if not args.no_browser:
                subprocess.run(["open", FRONTEND], check=False)
            detached = args.detach
            if detached or not launcher.children:
                LOGGER.info("服务保持运行；运行输出见 .hireflow-run/runtime/。")
                return 0
            LOGGER.info("保持此窗口开启；Ctrl+C或关闭窗口会停止本次新启动的前后端。Docker与LM Studio保持运行。")
            while True:
                if any(child.poll() is not None for child in launcher.children):
                    raise LaunchError("前端或后端意外退出，请查看日志后重新双击启动。")
                time.sleep(1)
        except KeyboardInterrupt:
            LOGGER.info("\n正在停止本次启动的前后端…")
            return 0
        except (LaunchError, OSError, ValueError, subprocess.TimeoutExpired) as error:
            # 自定义错误只包含步骤说明；其他异常不直接打印以免泄露连接凭据。
            LOGGER.error("启动未完成：%s", str(error) if isinstance(error, LaunchError) else "依赖或服务检查失败，请查看启动日志和配置。")
            return 1
        finally:
            if not detached:
                launcher.cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
