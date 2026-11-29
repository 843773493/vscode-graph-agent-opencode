"""将冻结的 Workspace v4 active 快照及其物化来源转换为 v5。"""

import json
import sqlite3
from dataclasses import replace
from hashlib import sha256

from app.services.infrastructure.config.snapshot import build_config_snapshot
from app.services.infrastructure.config.state import (
    build_snapshot_secret_binding_summary,
    prepare_config_for_persistence,
    restore_environment_secret_references,
)
from app.services.infrastructure.config_service import ConfigService
from configs.inheritance.values import thaw
from configs.migrations.workspace.v4_jsonc_to_v5_jsonc import (
    migrate_workspace_document,
    migrate_workspace_values,
)
from configs.runtime import validate_config_payload


def document_bytes(payload: dict) -> bytes:
    return (json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()


def upgrade_workspace_snapshot(connection: sqlite3.Connection, service: ConfigService, default_plan: dict) -> None:
    connection.row_factory = sqlite3.Row
    row = connection.execute("SELECT * FROM config_active_snapshot WHERE config_domain='workspace'").fetchone()
    if row is None or row["schema_version"] != 4 or row["state"] != "active":
        raise ValueError("模型方案转换只接受已结算的 Workspace v4 active 快照")
    if (connection.execute("SELECT 1 FROM config_pending_candidate WHERE state NOT IN ('active','discarded','rejected')").fetchone()
            or connection.execute("SELECT 1 FROM config_apply_claim").fetchone()
            or connection.execute("SELECT 1 FROM config_apply_journal WHERE state IN ('applying','recovery_required')").fetchone()):
        raise ValueError("Workspace 有未结算的配置发布，须在旧运行时结算")
    baseline = json.loads(row["source_baseline_json"])
    details, _ = service._persisted_source_details(baseline)
    documents = {}
    runtime_override = {}
    for key, item in baseline.items():
        if key == service._RUNTIME_OVERRIDE_CONFIG_KEY:
            runtime_override = item["document"]["settings"]["workspace"]["ui"]
        else:
            documents[item["uri"]] = migrate_workspace_document(item["document"], default_plan)
    graph = service._build_source_graph(source_documents=documents, runtime_override=runtime_override)
    settings = thaw(graph.resolve_scope().settings)
    payload = {**settings["workspace"], "network": settings["network"], "config_version": 5}
    expected = migrate_workspace_values(restore_environment_secret_references(json.loads(row["payload_json"])), default_plan)
    expected["config_version"] = 5
    if prepare_config_for_persistence(payload, resolve_environment=False) != prepare_config_for_persistence(expected, resolve_environment=False):
        raise ValueError("转换后有效快照与旧有效配置不一致，保留原件")
    validate_config_payload(payload, schema=service._load_schema())
    # 保留历史来源修订。正常启动比较文件字节，沿原 source owner 观测新一代。
    snapshot = build_config_snapshot(
        payload, source_paths=(), graph=graph, source_details=tuple(replace(
            source, layer_digest=sha256(document_bytes(documents[source.uri])).hexdigest()
        ) if source.uri in documents else source for source in details),
        origins=service._graph_origins(graph),
    )
    service._validate_agent_tool_policies(payload)
    service._llm_resolution.list_models(graph)
    baseline, _, revisions, digests = service._source_baseline(snapshot)
    persisted = prepare_config_for_persistence(payload, resolve_environment=False)
    connection.execute(
        "UPDATE config_active_snapshot SET payload_json=?,source_baseline_json=?,layer_revisions_json=?,"
        "layer_digests_json=?,effective_digest=?,secret_bindings_json=?,schema_version=5 WHERE config_domain='workspace'",
        (json.dumps(persisted), json.dumps(baseline), json.dumps(revisions), json.dumps(digests),
         snapshot.revision, json.dumps(build_snapshot_secret_binding_summary(persisted, baseline))),
    )
    for source in connection.execute("SELECT * FROM config_source_layers WHERE config_version=4").fetchall():
        migrated = (migrate_workspace_document(json.loads(source["payload_json"]), default_plan)
                    if source["payload_json"] is not None else None)
        digest = sha256(document_bytes(migrated)).hexdigest() if migrated is not None else None
        connection.execute(
            "UPDATE config_source_layers SET config_version=5,payload_json=?,layer_digest=? WHERE config_key=?",
            (json.dumps(migrated) if migrated is not None else None, digest, source["config_key"]),
        )
