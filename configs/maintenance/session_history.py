"""固定旧来源的会话历史升级；复用原维护屏障、备份、CAS 发布与恢复。"""

from __future__ import annotations

import argparse
import json
import sqlite3
from collections.abc import Callable
from contextlib import ExitStack, closing
from dataclasses import dataclass
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Literal, cast
from uuid import uuid4

from app.core.atomic_fs import fsync_directory, fsync_file
from app.core.path_utils import build_session_catalog_components
from app.core.session_catalog_store import SessionCatalogStore
from app.core.session_catalog_store.migrations.v11_sqlite_to_v12_sqlite import (
    upgrade_catalog_v11,
    validate_catalog_v11,
)
from app.core.session_catalog_store.migrations.v13_sqlite_to_v14_sqlite import (
    upgrade_catalog_v13,
)
from app.core.session_catalog_store.validators import validate_session_storage_identity
from app.core.session_control_primitives import CONTROL_DATABASE_NAME
from app.core.session_control_store import SessionControlStore
from app.core.session_control_store.migrations.v18_sqlite_to_v20_sqlite import (
    upgrade_control_v18,
    validate_control_v18,
)
from app.core.session_control_store.migrations.v20_sqlite_to_v21_sqlite import (
    upgrade_control_v20,
    validate_control_v20,
)
from app.core.session_control_store.migrations.v22_sqlite_to_v23_sqlite import (
    upgrade_control_v22,
)
from app.core.session_control_thread_catalog.thread_catalog import read_fence_row
from app.core.sqlite_state import sqlite_file_uri
from app.core.workspace_identity import read_workspace_id
from app.services.infrastructure.rollout_context.storage.migrations.v26_sqlite_to_v28_sqlite import (
    upgrade_rollout_v26,
    validate_rollout_v26,
)
from app.services.infrastructure.rollout_context.storage.migrations.v34_sqlite_to_v35_sqlite import (
    upgrade_rollout_v34,
    validate_rollout_v34,
)
from app.services.infrastructure.rollout_context.storage.schema import (
    ROLLOUT_SCHEMA_VERSION,
)
from app.services.infrastructure.session_trace.migrations.v1_jsonl_to_v3_sqlite import (
    LEGACY_FILES,
    convert_trace_v1,
    iter_v1_trace,
)
from configs.installer import atomic_write
from configs.maintenance.runtime_logging_commit import (
    MigrationAsset,
    MigrationJournal,
    _backup_database,
    _digest,
    _json_bytes,
    _lock_databases,
    _publish,
)


@dataclass(frozen=True)
class SessionHistoryPlan:
    workspace: Path
    databases: tuple[tuple[Path, Callable[[sqlite3.Connection], None]], ...]
    traces: tuple[tuple[Path, str, str], ...]
    source_commit: str = "bf0f2e1d9d037efcb0210c458fa157fb4d54a27a"


class SessionHistoryJournal(MigrationJournal):
    format_version: Literal[1]
    source_commit: str
    discarded_trace_events: list[dict[str, object]]


def _readonly(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(sqlite_file_uri(path) + "?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    connection.execute("BEGIN")
    return connection


def _checkpoint(path: Path) -> None:
    # 整文件备份及 CAS 必须包含已提交 WAL；忙碌 reader/writer 不能被文件替换绕过。
    with closing(sqlite3.connect(sqlite_file_uri(path) + "?mode=rw", uri=True, timeout=0)) as connection:
        if connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] != 0:
            raise RuntimeError(f"历史 SQLite 仍有活跃使用者，保留原件: {path}")


def require_current_session_catalog(workspace: Path) -> None:
    """启动只核对目录版本；固定历史转换是独立的离线操作。"""
    catalog = workspace / ".boxteam/navigation/session-catalog.sqlite"
    if not catalog.exists():
        return
    with closing(_readonly(catalog)) as connection:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
    if version == SessionCatalogStore.SCHEMA_VERSION:
        return
    if version == 12:
        raise ValueError(
            f"会话目录 catalog v12 无通用升级链，保留原件: {catalog}。"
            "已授权的 dev 模型方案来源请用 configs.maintenance.model_plans --preview 核对。"
        )
    if version == 11:
        raise ValueError(
            f"旧会话历史转换只到 catalog v12，缺少可用于当前版本的升级链，保留原件: {workspace}"
        )
    raise ValueError(
        f"会话目录 catalog v{version} 缺少可用于当前 v{SessionCatalogStore.SCHEMA_VERSION} 的升级链，保留原件: {catalog}"
    )


def preview_session_history(workspace: Path) -> SessionHistoryPlan | None:
    """只从已登记的 catalog 及 main Thread 读取来源，不扫盘补身份。"""
    root = workspace / ".boxteam"
    catalog = root / "navigation/session-catalog.sqlite"
    if not catalog.exists():
        return None
    with closing(_readonly(catalog)) as connection:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version in {12, SessionCatalogStore.SCHEMA_VERSION}:
            return None
        validate_catalog_v11(connection)
        sessions = connection.execute("SELECT * FROM nodes WHERE kind='session'").fetchall()
    databases: list[tuple[Path, Callable[[sqlite3.Connection], None]]] = [(catalog, upgrade_catalog_v11)]
    traces: list[tuple[Path, str, str]] = []
    for session in sessions:
        session_id, thread_id = session["node_id"], session["main_thread_id"]
        locator = session["storage_relative_locator"]
        validate_session_storage_identity(session_id, datetime.fromisoformat(session["created_at"]), locator)
        node = root / locator
        if node.is_symlink() or not node.is_dir() or node.resolve() != node:
            raise ValueError(f"旧 catalog 定位的会话目录缺失或被替换，保留原件: {node}")
        control = node / "session-control.sqlite"
        with closing(_readonly(control)) as connection:
            validate_control_v18(connection)
            threads = connection.execute("SELECT thread_id,kind FROM thread_catalog").fetchall()
            if [tuple(row) for row in threads] != [(thread_id, "main")]:
                raise ValueError("固定来源升级尚未登记 child Thread 恢复合同，保留原件")
        databases.append((control, upgrade_control_v18))
        rollout = node / "threads" / thread_id / "rollout/index.sqlite"
        jsonl = rollout.with_name("rollout.jsonl")
        if rollout.exists():
            with closing(_readonly(rollout)) as connection:
                validate_rollout_v26(connection, jsonl, session_id=session_id, thread_id=thread_id)
            databases.append((rollout, partial(upgrade_rollout_v26, jsonl_path=jsonl, session_id=session_id, thread_id=thread_id)))
        trace = node / "logs/traces"
        if (trace / "trace.sqlite").exists():
            raise ValueError(f"固定来源不能混用 Trace JSONL 与 SQLite，保留原件: {trace}")
        if any((trace / name).exists() for name in LEGACY_FILES):
            for _record in iter_v1_trace(trace, session_id=session_id, main_thread_id=thread_id):
                pass
            traces.append((trace, session_id, thread_id))
    return SessionHistoryPlan(workspace, tuple(databases), tuple(traces))


def preview_queue_dispatch(workspace: Path) -> SessionHistoryPlan | None:
    """显式授权的 dev v20/v34 来源；只沿权威 catalog 定位，不自动扩展支持范围。"""
    root = workspace / ".boxteam"
    with closing(_readonly(root / "navigation/session-catalog.sqlite")) as connection:
        if connection.execute("PRAGMA user_version").fetchone()[0] != 12:
            raise ValueError("队列语义转换要求当前会话 catalog v12")
        sessions = connection.execute("SELECT * FROM nodes WHERE kind='session'").fetchall()
    databases: list[tuple[Path, Callable[[sqlite3.Connection], None]]] = []
    for session in sessions:
        session_id, thread_id = session["node_id"], session["main_thread_id"]
        locator = session["storage_relative_locator"]
        validate_session_storage_identity(session_id, datetime.fromisoformat(session["created_at"]), locator)
        node = root / locator
        if node.is_symlink() or not node.is_dir() or node.resolve() != node:
            raise ValueError(f"catalog 定位的会话目录缺失或被替换，保留原件: {node}")
        control = node / "session-control.sqlite"
        with closing(_readonly(control)) as connection:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            if version != 21:
                validate_control_v20(connection)
                databases.append((control, upgrade_control_v20))
            threads = connection.execute("SELECT thread_id,kind FROM thread_catalog").fetchall()
            if [tuple(row) for row in threads] != [(thread_id, "main")]:
                raise ValueError("本次授权的队列转换来源只包含 main Thread，保留原件")
        rollout = node / "threads" / thread_id / "rollout/index.sqlite"
        if rollout.exists():
            jsonl = rollout.with_name("rollout.jsonl")
            with closing(_readonly(rollout)) as connection:
                version = connection.execute("SELECT schema_version FROM database_meta WHERE singleton_id=1").fetchone()[0]
                if version == 35:
                    continue
                validate_rollout_v34(connection, jsonl, session_id=session_id, thread_id=thread_id)
            databases.append((rollout, partial(upgrade_rollout_v34, jsonl_path=jsonl, session_id=session_id, thread_id=thread_id)))
    return SessionHistoryPlan(workspace, tuple(databases), (), "cecd06d38778a28d7ec0de4eef66a3446fa2eb17") if databases else None


def _prepare(plan: SessionHistoryPlan) -> SessionHistoryJournal:
    root = plan.workspace / ".boxteam"
    backup_root = root / "session-history-migrations" / uuid4().hex
    backup_root.mkdir(parents=True, mode=0o700)
    assets: list[MigrationAsset] = []
    discarded: list[dict[str, object]] = []

    def asset(path: Path, before: Path, after: Path) -> None:
        assets.append({"kind": "file", "path": str(path), "before": str(before), "after": str(after),
                       "before_digest": _digest(before), "after_digest": _digest(after)})

    for index, (path, convert) in enumerate(plan.databases):
        _checkpoint(path)
        before, after = backup_root / f"db-{index}.before.sqlite", backup_root / f"db-{index}.after.sqlite"
        atomic_write(before, path.read_bytes(), 0o600)
        atomic_write(after, before.read_bytes(), 0o600)
        with closing(sqlite3.connect(after)) as candidate:
            candidate.row_factory = sqlite3.Row
            convert(candidate)
        asset(path, before, after)
    for index, (directory, session_id, thread_id) in enumerate(plan.traces):
        before = backup_root / f"trace-{index}.before"
        for name in LEGACY_FILES:
            path = directory / name
            if path.exists():
                atomic_write(before / name, path.read_bytes(), 0o600)
        after = backup_root / f"trace-{index}.after.sqlite"
        counts = convert_trace_v1(before, after, session_id=session_id, main_thread_id=thread_id)
        if counts:
            discarded.append({"session_id": session_id, "counts": counts})
        asset(directory / "trace.sqlite", backup_root / "absent", after)
        for name in LEGACY_FILES:
            asset(directory / name, before / name, backup_root / "absent")
    fsync_directory(backup_root)
    fsync_directory(backup_root.parent)
    return {"format_version": 1, "action": "session-history", "state": "prepared", "workspaces": [str(plan.workspace)],
            "source_commit": plan.source_commit, "discarded_trace_events": discarded,
            "assets": assets, "backup_root": str(backup_root), "settings": None,
            "guards": [str(root / "state/workspace.sqlite"), str(root / "workspace.jsonc")],
            "databases": [], "format_notice": "原 catalog 创建意图和 preimage、SQLite 与 Trace JSONL 全部保存在 backup_root；消息及请求正文不重写。"}


def preview_thread_selection(workspace: Path) -> SessionHistoryPlan:
    box = workspace / ".boxteam"
    catalog = box / "navigation/session-catalog.sqlite"
    workspace_id = read_workspace_id(workspace)
    databases: list[tuple[Path, Callable[[sqlite3.Connection], None]]] = []
    with closing(_readonly(catalog)) as connection:
        if connection.execute("PRAGMA user_version").fetchone()[0] != 13:
            raise ValueError(f"Thread 选择转换只接受 catalog v13: {catalog}")
        if (connection.execute("SELECT 1 FROM nodes WHERE state<>'active'").fetchone()
                or connection.execute("SELECT 1 FROM session_creation_records WHERE state='preparing'").fetchone()
                or connection.execute(
                    "SELECT 1 FROM fork_source_captures WHERE state NOT IN ('materialized','aborted') "
                    "OR export_release_state='pending'"
                ).fetchone()):
            raise ValueError(f"dev 会话创建、删除或 fork 尚未结算: {workspace}")
        for row in connection.execute(
            "SELECT node_id, main_thread_id, created_at, storage_relative_locator, workspace_id, "
            "current_agent_id, current_model_plan_id FROM nodes WHERE kind='session'"
        ):
            session_id, thread_id, created, locator, owner, agent_id, model_plan_id = row
            validate_session_storage_identity(session_id, datetime.fromisoformat(created), locator)
            node = box / locator
            path = node / "session-control.sqlite"
            if owner != workspace_id or not path.is_file() or path.resolve() != path:
                raise ValueError(f"会话控制库与登记来源不符: {path}")
            if (node / "pending_requests.json").exists():
                raise ValueError(f"旧待执行请求须由原运行时结算后再转换: {node}")
            databases.append((path, partial(upgrade_control_v22, path=path, main_thread_id=thread_id,
                                            agent_id=agent_id, model_plan_id=model_plan_id)))
    databases.append((catalog, partial(upgrade_catalog_v13, path=catalog)))
    return SessionHistoryPlan(workspace, tuple(databases), (), "436395bfd48c5558ea8acdd14d7cfdeb11292f69")


def migrate_session_history(
    workspace: Path, *, restore: bool = False, queue_dispatch: bool = False, thread_selection: bool = False,
) -> dict[str, object] | None:
    workspace = workspace.expanduser().resolve()
    journal_name = ".session-history-migration.json"
    plan_builder = preview_session_history
    if queue_dispatch:
        journal_name = ".session-queue-dispatch-migration.json"
        plan_builder = preview_queue_dispatch
    if thread_selection:
        journal_name = ".session-thread-selection-migration.json"
        plan_builder = preview_thread_selection
    journal_path = workspace / ".boxteam" / journal_name
    with ExitStack() as stack:
        # 与真实 Workspace 启动共用同一进程 ownership；未停写时不创建备份或候选。
        _lock_databases([workspace / ".boxteam/state/workspace.sqlite"], stack)
        journal = cast(SessionHistoryJournal | None, json.loads(journal_path.read_bytes()) if journal_path.exists() else None)
        if journal is not None and journal["format_version"] != 1:
            raise ValueError("会话历史迁移 journal 版本未知，保留原件")
        if journal is not None and journal["workspaces"] != [str(workspace)]:
            raise ValueError("会话历史迁移属于另一工作区，禁止重绑定")
        if journal is not None and journal["state"] == "restored" and not restore:
            raise ValueError("会话历史已显式回退，不自动反转原恢复方向")
        if journal is None:
            if restore:
                raise ValueError("没有可恢复的会话历史迁移原件")
            plan = plan_builder(workspace)
            if plan is None:
                return None
            journal = _prepare(plan)
            atomic_write(journal_path, _json_bytes(journal), 0o600)
        if restore or journal["state"] != "completed":
            # 发布时也先合入 WAL，再按冻结原件做 CAS，避免遗漏备份之后的已提交页。
            for entry in journal["assets"]:
                path = Path(entry["path"])
                if path.suffix == ".sqlite" and path.exists():
                    _checkpoint(path)
            _publish(journal_path, journal, {}, restore=restore or journal["state"] == "restoring")
            for directory in {Path(asset["path"]).parent for asset in journal["assets"]}:
                fsync_directory(directory)
        return {"state": journal["state"], "backup_root": journal["backup_root"], "journal": str(journal_path),
                "source_commit": journal["source_commit"], "discarded_trace_events": journal["discarded_trace_events"]}


def _require_settled_graph_binding(
    control: sqlite3.Connection, control_path: Path, index: Path, *, session_id: str, thread_id: str,
) -> None:
    if (read_fence_row(control, database_path=control_path)[0] != "active"
            or control.execute(
                "SELECT 1 FROM session_operation_leases WHERE state IN ('active','settling') "
                "UNION ALL SELECT 1 FROM thread_execution_intents WHERE thread_id=? AND state='pending' "
                "UNION ALL SELECT 1 FROM background_tasks WHERE thread_id=? "
                "AND (status IN ('pending','running','reconcile_required') OR external_effect_pending=1) LIMIT 1",
                (thread_id, thread_id),
            ).fetchone()):
        raise ValueError(f"会话操作或后台任务尚未结算，须用原运行时处理: {session_id}/{thread_id}")
    if index.resolve() != index:
        raise ValueError(f"rollout 索引路径已被替换: {session_id}/{thread_id}")
    if not index.exists():
        if index.with_name("rollout.jsonl").exists() or index.with_name("index.sqlite-wal").exists():
            raise ValueError(f"rollout 索引缺失，无法确认执行已结算: {session_id}/{thread_id}")
        return
    with closing(_readonly(index)) as history:
        owner = history.execute(
            "SELECT session_id,thread_id,schema_version,database_state FROM database_meta WHERE singleton_id=1"
        ).fetchone()
        if owner is None or tuple(owner) != (session_id, thread_id, ROLLOUT_SCHEMA_VERSION, "active"):
            raise ValueError(f"rollout 归属、结构版本或状态不匹配: {session_id}/{thread_id}")
        if history.execute(
            "SELECT 1 FROM execution_queue WHERE phase<>'terminal' "
            "UNION ALL SELECT 1 FROM executions WHERE outcome='unknown' "
            "UNION ALL SELECT 1 FROM runtime_execution_wakeups WHERE state='pending' "
            "UNION ALL SELECT 1 FROM model_calls WHERE outcome='unknown' "
            "UNION ALL SELECT 1 FROM tool_calls WHERE status='pending' LIMIT 1"
        ).fetchone():
            raise ValueError(f"存在未结算执行或调用，须用原 Graph 处理: {session_id}/{thread_id}")


def migrate_thread_graph_binding(
    workspace: Path, session_id: str, *, preview: bool = False,
) -> dict[str, object]:
    """显式升级指定会话的主 Thread，复用 Workspace 停写锁和原控制库事务。"""
    from app.agents.graph_binding import GRAPH_FACTORY_REGISTRY, GraphBinding
    from app.core.session_control_thread_catalog.migrations import (
        v18_sqlite_to_v19_sqlite as graph_binding_migration,
    )

    workspace = workspace.expanduser().resolve(strict=True)
    box = workspace / ".boxteam"
    workspace_id = read_workspace_id(workspace)
    with ExitStack() as stack:
        if not preview:
            _lock_databases([box / "state/workspace.sqlite"], stack)
        catalog = build_session_catalog_components(box / "sessions", workspace_id, read_only=True)
        stack.callback(catalog.close)
        paths = catalog.resolver
        if paths.get_node(session_id).state != "active":
            raise ValueError(f"会话尚未就绪或正在删除: {session_id}")
        thread_id = paths.main_thread_id(session_id)
        index = paths.resolve_thread_node(session_id, thread_id) / "rollout/index.sqlite"
        control_path = paths.resolve_session_node(session_id) / CONTROL_DATABASE_NAME
        control = (stack.enter_context(closing(_readonly(control_path))) if preview
                   else _lock_databases([control_path], stack)[control_path])
        SessionControlStore.require_schema_version(
            control, database_path=control_path, expected_version=graph_binding_migration.CONTROL_SCHEMA_VERSION,
        )
        report = {"session_id": session_id, "thread_id": thread_id, "source_commit": graph_binding_migration.SOURCE_GRAPH_COMMIT,
                  "control_schema_version": graph_binding_migration.CONTROL_SCHEMA_VERSION,
                  "from_graph_revision": graph_binding_migration.SOURCE_BINDING[1],
                  "to_graph_revision": graph_binding_migration.TARGET_BINDING[1]}
        if not graph_binding_migration.needs_upgrade(control, thread_id):
            return {**report, "state": "already_migrated"}
        GRAPH_FACTORY_REGISTRY.resolve(GraphBinding(*graph_binding_migration.TARGET_BINDING))
        _require_settled_graph_binding(control, control_path, index, session_id=session_id, thread_id=thread_id)
        if preview:
            return {**report, "state": "preview"}

        backup_dir = box / "session-history-migrations" / uuid4().hex
        backup_dir.mkdir(parents=True, mode=0o700)
        backup = backup_dir / "session-control.before.sqlite"
        _backup_database(control_path, backup)
        with closing(_readonly(backup)) as original:
            if (original.execute("PRAGMA quick_check").fetchone()[0] != "ok"
                    or not graph_binding_migration.needs_upgrade(original, thread_id)):
                raise RuntimeError(f"Graph 绑定迁移备份校验失败: {backup}")
        fsync_file(backup)
        for directory in (backup_dir, backup_dir.parent, box):
            fsync_directory(directory)
        graph_binding_migration.upgrade_graph_binding(control, thread_id)
        control.commit()
        return {**report, "state": "completed", "backup": str(backup)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--preview", action="store_true")
    mode.add_argument("--restore", action="store_true")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--queue-dispatch", action="store_true", help="显式转换已授权的 dev 控制库 v20／历史索引 v34")
    source.add_argument("--thread-selection", action="store_true", help="显式转换已授权的 dev catalog v13／控制库 v22")
    source.add_argument("--graph-binding", metavar="SESSION_ID", help="升级指定会话的主 Thread Graph 绑定 18→19")
    args = parser.parse_args()
    if args.graph_binding is not None:
        if args.restore:
            parser.error("--restore 适用于存在原发布 journal 的历史迁移")
        result = migrate_thread_graph_binding(args.workspace, args.graph_binding, preview=args.preview)
    elif args.preview:
        workspace = args.workspace.expanduser().resolve(strict=True)
        if args.thread_selection:
            plan = preview_thread_selection(workspace)
            for path, convert in plan.databases:
                with closing(_readonly(path)) as before, closing(sqlite3.connect(":memory:")) as after:
                    before.backup(after)
                    convert(after)
        else:
            plan = preview_queue_dispatch(workspace) if args.queue_dispatch else preview_session_history(workspace)
        result = {"state": "preview", "databases": [str(path) for path, _ in plan.databases] if plan else [],
                  "traces": [str(path) for path, _, _ in plan.traces] if plan else []}
    else:
        result = migrate_session_history(args.workspace, restore=args.restore, queue_dispatch=args.queue_dispatch,
                                         thread_selection=args.thread_selection)
    print(json.dumps(result, ensure_ascii=False))
