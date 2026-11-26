"""显式配置迁移的启动屏障；恢复操作只由配置安装器执行。"""

from __future__ import annotations

import json
from pathlib import Path


def config_migration_marker(path: Path) -> Path:
    return path.with_name(f".{path.name}.runtime-logging-migration.json")


def require_settled_config_migration(path: Path) -> None:
    marker = config_migration_marker(path)
    if not marker.exists():
        return
    pointer = json.loads(marker.read_text(encoding="utf-8"))
    journal_path = Path(pointer["journal"])
    journal = json.loads(journal_path.read_text(encoding="utf-8"))
    if journal["state"] not in {"completed", "restored"}:
        if journal.get("action") == "session-history":
            queue_option = " --queue-dispatch" if journal_path.name == ".session-queue-dispatch-migration.json" else ""
            raise RuntimeError(
                "控制面迁移尚未完成，禁止读取部分迁移状态；停止相关服务后执行 "
                "uv run python -m configs.maintenance.session_history "
                f"--workspace {journal['workspaces'][0]!r}{queue_option} 续跑，或加 --restore 恢复原件。"
            )
        action = journal.get("action", "migrate-runtime-config")
        raise RuntimeError(
            "控制面迁移尚未完成，禁止读取部分迁移状态；停止相关服务后执行 "
            f"uv run python -m configs.boxteam {action} 继续，"
            "或加 --restore 恢复原件。"
        )
