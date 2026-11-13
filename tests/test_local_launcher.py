"""启动器边界回归：保护其他服务、识别模型缺失、只清理本轮进程。"""

from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from scripts.launch_local import Launcher, LaunchError


def test_foreign_frontend_port_is_never_replaced(tmp_path, monkeypatch):
    """别的项目占据3000时明确失败，不启动第二个前端或终止占用者。"""
    launcher = Launcher(tmp_path)
    monkeypatch.setattr(launcher, "port_open", lambda _: True)
    monkeypatch.setattr(launcher, "project_listener", lambda *_: False)
    start = Mock()
    monkeypatch.setattr(launcher, "spawn", start)
    with pytest.raises(LaunchError, match="3000端口已被其他项目占用"):
        launcher.start_frontend()
    start.assert_not_called()


def test_foreign_api_is_not_accepted_as_hireflow(tmp_path, monkeypatch):
    """即使对方健康响应长得相似，非本项目的监听进程也不能被复用。"""
    launcher = Launcher(tmp_path)
    monkeypatch.setattr(launcher, "port_open", lambda _: True)
    monkeypatch.setattr(launcher, "project_listener", lambda *_: False)
    monkeypatch.setattr(launcher, "output", lambda *_: "")
    monkeypatch.setattr(launcher, "json_url", lambda *_: {"api": "HireFlow"})
    start = Mock()
    monkeypatch.setattr(launcher, "spawn", start)
    with pytest.raises(LaunchError, match="8000端口已被其他程序占用"):
        launcher.start_backend()
    start.assert_not_called()


def test_child_exit_is_not_reported_as_ready(tmp_path):
    """新服务已退出时，即使端口探测暂时能返回成功也不能报告本轮启动成功。"""
    launcher = Launcher(tmp_path)
    with pytest.raises(LaunchError, match="提前退出"):
        launcher.wait("后端", lambda: True, timeout=1, child=SimpleNamespace(poll=lambda: 1))


def test_cleanup_only_signals_children_created_this_run(tmp_path, monkeypatch):
    """清理基于本轮Popen对象，绝不按端口、进程名或过期PID批量杀进程。"""
    launcher = Launcher(tmp_path)
    alive = SimpleNamespace(pid=43210, poll=lambda: None, wait=Mock())
    exited = SimpleNamespace(pid=43211, poll=lambda: 0, wait=Mock())
    launcher.children = [alive, exited]
    kill = Mock()
    monkeypatch.setattr("scripts.launch_local.os.killpg", kill)
    launcher.cleanup()
    assert kill.call_count == 1 and kill.call_args.args[0] == alive.pid
    assert launcher.children == []


def test_loaded_model_is_reused_without_reloading(tmp_path, monkeypatch):
    """已经加载的配置模型应被复用，避免打断用户正在进行的模型请求。"""
    launcher = Launcher(tmp_path)
    monkeypatch.setattr("scripts.launch_local.shutil.which", lambda _: "/mock/lms")
    monkeypatch.setattr(launcher, "json_url", lambda *_: {"data": []})
    monkeypatch.setattr(launcher, "output", lambda *_: '[{"identifier":"configured-model"}]')
    run = Mock()
    monkeypatch.setattr(launcher, "run", run)
    launcher.ensure_local_model("configured-model", "http://localhost:1234/v1")
    run.assert_not_called()


def test_missing_model_never_substitutes_another_model(tmp_path, monkeypatch):
    """没有下载配置模型时明确指出缺失，不自动换模型或下载其他模型。"""
    launcher = Launcher(tmp_path)
    monkeypatch.setattr("scripts.launch_local.shutil.which", lambda _: "/mock/lms")
    monkeypatch.setattr(launcher, "json_url", lambda *_: {"data": []})
    monkeypatch.setattr(launcher, "output", lambda *_: "[]")
    run = Mock()
    monkeypatch.setattr(launcher, "run", run)
    with pytest.raises(LaunchError, match="尚未下载配置中的模型"):
        launcher.ensure_local_model("configured-model", "http://localhost:1234/v1")
    run.assert_not_called()
