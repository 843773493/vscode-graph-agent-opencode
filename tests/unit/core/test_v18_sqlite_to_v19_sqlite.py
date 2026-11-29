"""验证显式 Graph 换绑的停写、备份及原执行保护。"""

import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from app.agents.graph_binding import (
    DEEP_AGENT_GRAPH_BINDING,
    GraphBindingOwnerKey,
    SessionControlGraphBindingStore,
    resolve_graph_binding,
)
from app.core.path_utils import build_session_catalog_components, catalog_provider_scope
from app.core.session_control_primitives import CONTROL_DATABASE_NAME
from app.core.session_control_store import SessionControlStore, ThreadGraphBindingRecord
from app.core.session_control_thread_catalog.migrations.v18_sqlite_to_v19_sqlite import (
    SOURCE_BINDING,
)
from app.services.infrastructure.rollout_context.checkpoint.saver import (
    RolloutCheckpointSaver,
)
from app.services.infrastructure.workspace_state_store import WorkspaceStateStore
from configs.maintenance.session_history import migrate_thread_graph_binding
from tests.unit.core.catalog_workspace_helper import make_session_metadata


@pytest.mark.asyncio
async def test_explicit_graph_migration_preserves_history_and_rejects_unsettled_execution(
    empty_workspace_scope: tuple[str, Path],
) -> None:
    workspace_id, workspace = empty_workspace_scope
    catalog = build_session_catalog_components(workspace / ".boxteam/sessions", workspace_id)
    try:
        record = await catalog.creation_service.prepare(
            idempotency_key="graph-v18",
            title="Graph 迁移测试",
            parent_node_id=None,
            graph_binding=ThreadGraphBindingRecord(*SOURCE_BINDING),
            session_metadata=make_session_metadata(),
        )
        await catalog.creation_service.publish_prepared(record)
        session_id, thread_id = record.session_id, record.main_thread_id
        paths = catalog.resolver
        control_path = paths.resolve_session_node(session_id) / CONTROL_DATABASE_NAME
        backups = workspace / ".boxteam/session-history-migrations"
        with catalog_provider_scope(catalog), RolloutCheckpointSaver(catalog.sessions_root) as saver:
            acceptance = saver.accept_turn(
                session_id, thread_id=thread_id, accepted_ingress_id="ingress-before-upgrade",
                acceptance_idempotency_key="accept-before-upgrade", job_id="job-before-upgrade",
                admission_idempotency_key="admission-before-upgrade", root_item_id="item-before-upgrade",
                payload="保留原会话的消息",
            )
            with pytest.raises(ValueError, match="未结算执行"):
                migrate_thread_graph_binding(workspace, session_id)
            assert not backups.exists()
            saver.mark_execution_lost(
                session_id,
                thread_id=thread_id,
                turn_id=acceptance["turn_id"],
                execution_id=acceptance["initial_execution_id"],
            )
        rollout = paths.resolve_thread_node(session_id, thread_id) / "rollout"
        history = {name: (rollout / name).read_bytes() for name in ("index.sqlite", "rollout.jsonl")}
        assert migrate_thread_graph_binding(workspace, session_id, preview=True)["state"] == "preview"
        assert not backups.exists()
        with WorkspaceStateStore(workspace_root=workspace), pytest.raises(RuntimeError, match="另一个进程占用"):
            migrate_thread_graph_binding(workspace, session_id)
        assert not backups.exists()

        # 保留一致的 Graph 四元组，单独模拟旧控制库版本。
        with closing(sqlite3.connect(control_path)) as control:
            control.execute("PRAGMA user_version = 21")
        for preview in (True, False):
            with pytest.raises(RuntimeError, match="user_version=21, supported=23"):
                migrate_thread_graph_binding(workspace, session_id, preview=preview)
        assert not backups.exists()
        with closing(sqlite3.connect(control_path)) as control:
            control.execute("PRAGMA user_version = 23")
        with closing(SessionControlStore(control_path, read_only=True)) as control:
            assert control.get_thread_graph_binding(thread_id) == record.graph_binding

        result = migrate_thread_graph_binding(workspace, session_id)
        assert result["state"] == "completed"
        assert result["control_schema_version"] == 23
        assert result["thread_id"] == thread_id
        backup_path, = backups.glob("*/session-control.before.sqlite")
        assert result["backup"] == str(backup_path)
        with closing(SessionControlStore(backup_path, read_only=True)) as backup:
            assert backup.get_thread_graph_binding(thread_id) == record.graph_binding
        binding_store = SessionControlGraphBindingStore(
            lambda _: SessionControlStore(control_path, read_only=True),
        )
        assert resolve_graph_binding(
            store=binding_store, owner=GraphBindingOwnerKey(session_id, thread_id),
        ) == DEEP_AGENT_GRAPH_BINDING
        assert {name: (rollout / name).read_bytes() for name in history} == history
        assert migrate_thread_graph_binding(workspace, session_id)["state"] == "already_migrated"
        assert list(backups.glob("*/session-control.before.sqlite")) == [backup_path]
    finally:
        catalog.close()
