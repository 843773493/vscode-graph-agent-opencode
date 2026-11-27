"""真实 Gateway 安装主题，原 Workbench 选择、撤销和刷新恢复。"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

import httpx
import pytest

from tests.harness.python.run_context import TestRunContext
from tests.harness.python.web_workbench import (
    web_workbench_assets as web_workbench_assets,  # noqa: PLC0414
)
from tests.support.paths import chromium_temporary_environment
from tests.support.plugin_package import install_plugin
from tests.support.ports import integration_ports_for_file
from tests.support.processes.gateway import (
    LOCAL_TOKEN_HEADERS,
    close_gateway_process,
    start_gateway_process,
)
from tests.support.workspaces import (
    clear_test_provider_api_keys,
    install_test_workspace_config,
    prepare_default_test_workspace,
)


@pytest.fixture
def theme_workbench_assets(request: pytest.FixtureRequest) -> Path:
    prepared = os.getenv("BOXTEAM_SOURCE_WEB_ASSETS")
    return Path(prepared).resolve(strict=True) if prepared else request.getfixturevalue("web_workbench_assets")


@pytest.mark.asyncio
async def test_installed_theme_hot_switch_and_restore(request: pytest.FixtureRequest,
    integration_workspace_config_path: str, theme_workbench_assets: Path,
) -> None:
    import commentjson

    context = TestRunContext.from_test_file(Path(request.node.path)).prepare()
    port = integration_ports_for_file(Path(request.node.path)).port(20)
    workspace = prepare_default_test_workspace(workspace_root=context.workspace_root / "theme-ui",
        template_root=Path.cwd() / "tests/fixtures/workspaces/default_test_workspace",
        shared_skill_root=Path.cwd() / "resources/skills", fresh_identity=True)
    configuration_path = install_test_workspace_config(workspace_root=workspace,
        config_path=Path(integration_workspace_config_path), schema_path=Path.cwd() / "configs/workspace_schema.jsonc")
    configuration = commentjson.loads(configuration_path.read_text())
    clear_test_provider_api_keys(configuration)
    configuration["settings"]["workspace"].setdefault("runtime", {}).setdefault("gateway", {}).setdefault("connection", {})["url"] = f"http://127.0.0.1:{port}"
    configuration_path.write_text(json.dumps(configuration) + "\n")
    archive_path = context.artifacts_dir / "boxteam.alpine-lake-1.0.0.zip"
    with ZipFile(archive_path, "w", ZIP_DEFLATED) as archive:
        for name in ("plugin.jsonc", "alpine-lake.webp"):
            archive.write(Path.cwd() / "resources/plugins/alpine-lake" / name, name)
    server = start_gateway_process(workspace_root=workspace, default_backend_url=None, port=port,
        boxteam_home=context.boxteam_home_for_node(request.node.nodeid), artifacts_dir=context.artifacts_dir / "gateway",
        extra_env={"BOXTEAM_WEB_ASSETS": str(theme_workbench_assets)})
    try:
        with httpx.Client(base_url=f"http://127.0.0.1:{port}", headers=LOCAL_TOKEN_HEADERS, timeout=30) as client:
            health = client.get("/api/gateway/health").raise_for_status().json()["data"]
            gateway_id = health["gateway_id"]
            operation = install_plugin(lambda path, data: client.post(path, json=data), gateway_id=gateway_id, path=str(archive_path))
            assert operation.status == "succeeded"
            image_path = f"/api/gateway/theme-packages/{gateway_id}/boxteam.alpine-lake/1.0.0/alpine-lake/alpine-lake/background"
            image = client.get(image_path).raise_for_status()
            assert image.content == (Path.cwd() / "resources/plugins/alpine-lake/alpine-lake.webp").read_bytes()
            assert image.headers["content-type"] == "image/webp"
            assert client.get(image_path.replace(gateway_id, "other-gateway")).status_code == 409
            with httpx.Client(base_url=client.base_url) as unauthenticated:
                assert unauthenticated.get(image_path).status_code == 403
        chromium = os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH") or shutil.which("chromium")
        assert chromium, "主题产品验收需要 Chromium"
        driver = ["bun", "tests/integration/clients/web/plugin_themes.mjs"]
        with chromium_temporary_environment(context.runtime_root_for_node("browser") / "chromium-tmp") as temporary:
            result = await asyncio.to_thread(subprocess.run, driver, cwd=Path.cwd(), check=False,
                capture_output=True, text=True, timeout=120, env={**os.environ, **temporary,
                "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH": chromium,
                "BOXTEAM_THEME_UI_FIXTURE": json.dumps({"baseUrl": f"http://127.0.0.1:{port}",
                    "gatewayId": gateway_id, "artifacts": str(context.artifacts_dir)})})
        (context.artifacts_dir / "browser.stdout.raw").write_text(result.stdout)
        (context.artifacts_dir / "browser.stderr.raw").write_text(result.stderr)
        (context.artifacts_dir / "browser-process.json").write_text(json.dumps({"command": driver, "exit_code": result.returncode}))
        assert result.returncode == 0, f"{result.stdout}\n{result.stderr}\n{context.artifacts_dir}"
    finally:
        close_gateway_process(server)
