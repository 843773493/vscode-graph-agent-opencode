"""显式补充输入与原 canonical 接收、Thread revision、assembly 封存共用事务。"""

from __future__ import annotations

import sqlite3
from collections.abc import Mapping

from app.core.sqlite_state import utc_now_text
from app.domain.itemized.assembly_snapshot import ContextAssemblySnapshot
from app.domain.itemized.enums import CommitKind, TurnScope
from app.domain.itemized.execution_steering import (
    ExecutionSteerReceipt,
    ExecutionSteerSnapshot,
    SteerConflictError,
    SteerPendingError,
)
from app.domain.itemized.identity.item_projection import ItemProjectionIdentity
from app.domain.itemized.records import CanonicalItemRecord
from app.services.infrastructure.rollout_context.storage.catalog.view_items.store import (
    set_context_selection,
)
from app.services.infrastructure.rollout_context.storage.primitives import (
    RolloutNotMaterializedError,
    RolloutReadSnapshot,
)
from app.services.infrastructure.rollout_context.storage.transaction import strict_text


class RolloutExecutionSteeringMixin:
    def execution_steer_snapshot(self, session_id: str, thread_id: str) -> ExecutionSteerSnapshot:
        """完整 pending 引用和水位来自同一事务；导入历史不属于当前控制面。"""
        try:
            with self._storage.read_connection(session_id, thread_id) as connection:
                revision = connection.execute(
                    "SELECT revision FROM execution_queue_revision WHERE singleton_id=1",
                ).fetchone()[0]
                operations = connection.execute(
                    "SELECT s.operation_id FROM execution_steers s JOIN executions e ON e.execution_id=s.execution_id "
                    "WHERE s.checkpoint_ns='' AND s.status='pending' AND e.session_id=? AND e.thread_id=? "
                    "ORDER BY s.accepted_commit_id", (session_id, thread_id),
                ).fetchall()
                pending = tuple(self._steer_receipt(connection, session_id, thread_id, operation, "")
                                for (operation,) in operations)
                queued = connection.execute(
                    "SELECT 1 FROM execution_queue WHERE checkpoint_ns='' AND phase='queued' "
                    "AND json_type(input_json,'$.execution_binding.turn_id')='text' LIMIT 1",
                ).fetchone() is not None
                return ExecutionSteerSnapshot(revision, pending, queued)
        except RolloutNotMaterializedError:
            return ExecutionSteerSnapshot(0, (), False)

    @staticmethod
    def _steer_receipt(connection: sqlite3.Connection, session_id: str, thread_id: str,
                       operation_id: str, checkpoint_ns: str) -> ExecutionSteerReceipt | None:
        row = connection.execute(
            "SELECT s.execution_id,e.job_id,e.turn_id,s.message_id,s.item_id,s.submission_hash,"
            "s.status,s.revision,s.created_at,s.reason,s.assembly_id,s.model_call_id "
            "FROM execution_steers s JOIN executions e ON e.execution_id=s.execution_id "
            "WHERE s.checkpoint_ns=? AND s.operation_id=? AND e.session_id=? AND e.thread_id=?",
            (checkpoint_ns, operation_id, session_id, thread_id),
        ).fetchone()
        return None if row is None else ExecutionSteerReceipt(
            operation_id, session_id, thread_id, *row,
        )

    def execution_steer(self, session_id: str, thread_id: str, operation_id: str,
                        *, checkpoint_ns: str = "") -> ExecutionSteerReceipt | None:
        """只读原操作，不借查询恢复或应用输入。"""
        try:
            with self._storage.read_connection(session_id, thread_id, checkpoint_ns) as connection:
                receipt = self._steer_receipt(connection, session_id, thread_id, operation_id, checkpoint_ns)
                if receipt is None and connection.execute(
                    "SELECT 1 FROM executions WHERE admission_idempotency_key=? AND session_id=? AND thread_id=?",
                    (operation_id, session_id, thread_id),
                ).fetchone() is not None:
                    raise SteerConflictError("operation_id 已用于普通执行输入")
                return receipt
        except RolloutNotMaterializedError:
            return None

    def pending_execution_steers(self, session_id: str, thread_id: str, execution_id: str,
                                 *, checkpoint_ns: str = "") -> tuple[ExecutionSteerReceipt, ...]:
        with self._storage.read_connection(session_id, thread_id, checkpoint_ns) as connection:
            operations = connection.execute(
                "SELECT operation_id FROM execution_steers WHERE checkpoint_ns=? AND execution_id=? "
                "AND status='pending' ORDER BY accepted_commit_id", (checkpoint_ns, execution_id),
            ).fetchall()
            return tuple(self._steer_receipt(connection, session_id, thread_id, row[0], checkpoint_ns)
                         for row in operations)

    def pending_steer_input(self, snapshot: RolloutReadSnapshot, execution_id: str) -> CanonicalItemRecord | None:
        """在请求的原只读快照中取得队首正文，不提前修改共享选集。"""
        row = snapshot.connection.execute(
            "SELECT s.item_id FROM execution_steers s JOIN executions e ON e.execution_id=s.execution_id "
            "WHERE s.checkpoint_ns=? AND s.execution_id=? AND s.status='pending' "
            "AND e.session_id=? AND e.thread_id=? ORDER BY s.accepted_commit_id LIMIT 1",
            (snapshot.checkpoint_ns, execution_id, snapshot.session_id, snapshot.thread_id),
        ).fetchone()
        if row is None:
            return None
        return self._storage.read_items(
            snapshot.session_id, snapshot.thread_id, checkpoint_ns=snapshot.checkpoint_ns,
            item_ids=(row[0],), snapshot=snapshot,
        )[0]

    def steer_request_inputs(self, session_id: str, thread_id: str, execution_id: str, *,
                             known_message_ids: frozenset[str], checkpoint_ns: str = ""
                             ) -> tuple[tuple[ExecutionSteerReceipt, ...], tuple[CanonicalItemRecord, ...], str | None]:
        """补齐本次 Graph 缺少的已应用输入和一个候选，正文沿原快照定点读取。"""
        with self._storage.open_read_snapshot(session_id, thread_id, checkpoint_ns=checkpoint_ns) as snapshot:
            rows = snapshot.connection.execute(
                "SELECT operation_id,item_id,message_id,status FROM execution_steers "
                "WHERE checkpoint_ns=? AND execution_id=? AND status IN ('pending','applied') "
                "ORDER BY accepted_commit_id", (checkpoint_ns, execution_id),
            ).fetchall()
            pending = tuple(self._steer_receipt(snapshot.connection, session_id, thread_id, operation, checkpoint_ns)
                            for operation, _, _, status in rows if status == "pending")
            candidate = pending[0].operation_id if pending else None
            selected = [(operation, item_id, message_id) for operation, item_id, message_id, status in rows
                        if status == "applied" or operation == candidate]
            missing = tuple(item_id for _, item_id, message_id in selected if message_id not in known_message_ids)
            items = self._storage.read_items(session_id, thread_id, checkpoint_ns=checkpoint_ns,
                                             item_ids=missing, snapshot=snapshot) if missing else ()
            return pending, tuple(items), selected[-1][0] if selected else None

    @staticmethod
    def _next_input_revision(connection: sqlite3.Connection) -> int:
        return connection.execute(
            "UPDATE execution_queue_revision SET revision=revision+1 WHERE singleton_id=1 RETURNING revision",
        ).fetchone()[0]

    def accept_execution_steer(self, session_id: str, thread_id: str, *, execution_id: str,
                               operation_id: str, message_id: str, submission_hash: str,
                               payload: object, payload_kind: str,
                               extensions: Mapping[str, object] | None = None,
                               checkpoint_ns: str = "") -> ExecutionSteerReceipt:
        for name, value in (("operation_id", operation_id), ("message_id", message_id),
                            ("execution_id", execution_id), ("submission_hash", submission_hash)):
            strict_text(value, field=name)
        with self._storage.write_connection(session_id, thread_id, checkpoint_ns) as connection:
            connection.execute("BEGIN IMMEDIATE")
            original = self._steer_receipt(connection, session_id, thread_id, operation_id, checkpoint_ns)
            if original is not None:
                if (original.execution_id, original.message_id, original.submission_hash) != (
                    execution_id, message_id, submission_hash,
                ):
                    raise SteerConflictError("steer operation_id 已用于不同目标或输入")
                return original
            if connection.execute(
                "SELECT 1 FROM executions WHERE admission_idempotency_key=? AND session_id=? AND thread_id=?",
                (operation_id, session_id, thread_id),
            ).fetchone() is not None:
                raise SteerConflictError("operation_id 已用于普通执行输入")
            target = connection.execute(
                "SELECT e.turn_id,e.outcome,e.execution_origin,q.phase FROM executions e "
                "JOIN execution_queue q ON q.execution_id=e.execution_id "
                "WHERE e.session_id=? AND e.thread_id=? AND e.execution_id=? AND q.checkpoint_ns=?",
                (session_id, thread_id, execution_id, checkpoint_ns),
            ).fetchone()
            if target is None or target[0] is None or target[1:] != ("unknown", "user_turn", "started"):
                raise SteerConflictError("steer 目标不是正在运行的普通用户执行")
            if connection.execute(
                "SELECT 1 FROM execution_queue_pause WHERE checkpoint_ns=?", (checkpoint_ns,),
            ).fetchone() is not None:
                raise SteerConflictError("执行正在暂停或已经暂停")
            if connection.execute(
                "SELECT 1 FROM execution_queue WHERE checkpoint_ns=? AND phase='queued' "
                "AND json_type(input_json,'$.execution_binding.turn_id')='text' LIMIT 1", (checkpoint_ns,),
            ).fetchone() is not None:
                raise SteerConflictError("已有普通用户消息等待，须先处理或撤回队首")
            sequence = connection.execute(
                "SELECT last_item_sequence+1 FROM database_meta WHERE singleton_id=1",
            ).fetchone()[0]
            item = CanonicalItemRecord.create(
                item_sequence=sequence, item_id=f"item-{message_id}", semantic_kind="user_input",
                payload_kind=payload_kind, status="completed", payload=payload,
                producer_ref={"producer_kind": "user", "producer_id": message_id, "invocation_id": execution_id},
                projection_identity=ItemProjectionIdentity(projection_message_id=message_id),
                turn_id=target[0], turn_scope=TurnScope.TURN_MEMBER, wire_role="user", extensions=extensions,
            )
            commit_id, _ = self._storage._append_v2_records_transaction(
                connection, thread_id, checkpoint_ns, (item,), session_id=session_id,
                commit_kind=CommitKind.ITEM_CONVERGENCE.value, subject_id=item.item_id,
                idempotency_key=f"steer:{operation_id}", begin_transaction=False,
                metadata={"operation_id": operation_id, "execution_id": execution_id},
            )
            self._storage._bind_canonical_item_execution(connection, item_id=item.item_id, execution_id=execution_id)
            timestamp = utc_now_text()
            message_sequence = connection.execute(
                "SELECT last_message_sequence+1 FROM database_meta WHERE singleton_id=1",
            ).fetchone()[0]
            self._context.checkpoints._materialize_canonical_message_projection(
                connection, item, session_id=session_id, thread_id=thread_id, checkpoint_ns=checkpoint_ns,
                commit_id=commit_id, message_sequence=message_sequence, timestamp=timestamp,
            )
            connection.execute(
                "UPDATE storage_commits SET first_message_sequence=?,last_message_sequence=? WHERE commit_id=?",
                (message_sequence, message_sequence, commit_id),
            )
            connection.execute(
                "UPDATE database_meta SET last_message_sequence=?,history_view_revision=history_view_revision+1,"
                "updated_at=? WHERE singleton_id=1", (message_sequence, timestamp),
            )
            self._storage._append_context_view_items(
                connection, checkpoint_ns=checkpoint_ns, item_ids=(item.item_id,), context_selected=False,
            )
            connection.execute(
                "INSERT INTO execution_steers(checkpoint_ns,operation_id,execution_id,item_id,message_id,"
                "submission_hash,accepted_commit_id,status,revision,created_at) VALUES(?,?,?,?,?,?,?,'pending',?,?)",
                (checkpoint_ns, operation_id, execution_id, item.item_id, message_id, submission_hash,
                 commit_id, self._next_input_revision(connection), timestamp),
            )
            self._storage._commit_connection(connection)
            return self._steer_receipt(connection, session_id, thread_id, operation_id, checkpoint_ns)

    def bind_steer_in_assembly(self, connection: sqlite3.Connection, snapshot: ContextAssemblySnapshot,
                               checkpoint_ns: str) -> None:
        """首次采用与原 seal 原子提交；历史引用及 omission 不能充当采用。"""
        included = {entry.ref.ref_id for entry in snapshot.selection
                    if entry.included and entry.ref.ref_type == "canonical_item"}
        user_inputs = tuple(entry.ref.ref_id for entry in snapshot.selection
                            if entry.included and entry.ref.ref_type == "canonical_item"
                            and entry.ref.semantic_kind == "user_input")
        pending = connection.execute(
            "SELECT operation_id,item_id FROM execution_steers WHERE checkpoint_ns=? AND execution_id=? "
            "AND status='pending' ORDER BY accepted_commit_id", (checkpoint_ns, snapshot.execution_id),
        ).fetchall()
        allowed_candidate = pending[0][1] if pending else None
        if user_inputs:
            placeholders = ",".join("?" for _ in user_inputs)
            disallowed = connection.execute(
                f"SELECT item_id FROM execution_steers WHERE item_id IN ({placeholders}) "
                "AND status<>'applied' AND item_id IS NOT ? LIMIT 1", (*user_inputs, allowed_candidate),
            ).fetchone()
            if disallowed is not None:
                raise SteerConflictError("请求包含其它 pending 或未应用的 steer 输入")
        if not pending:
            return
        if pending[0][1] not in included:
            raise SteerPendingError("请求尚未包含等待首次采用的 steer 输入")
        if any(item_id in included for _, item_id in pending[1:]):
            raise SteerConflictError("一个 assembly 不得首次采用多条 steer")
        if snapshot.model_call_id is None or snapshot.active_view_id is None:
            raise SteerConflictError("steer 首次采用缺少 model call 或有效 context view")
        if connection.execute(
            "SELECT 1 FROM executions e JOIN execution_queue q ON q.execution_id=e.execution_id "
            "WHERE e.execution_id=? AND e.outcome='unknown' AND q.phase='started' "
            "AND NOT EXISTS(SELECT 1 FROM execution_queue_pause WHERE checkpoint_ns=?)",
            (snapshot.execution_id, checkpoint_ns),
        ).fetchone() is None:
            raise SteerConflictError("封存前 steer 目标已停止或暂停")
        if self._storage._active_context_view_id(connection, checkpoint_ns) != snapshot.active_view_id:
            raise SteerConflictError("封存前 steer 的 context view 已改变")
        # assembly 保留准备时的来源 view；应用只修改可写 head，不能回写已冻结 checkpoint。
        view_id = self._storage._writable_active_context_view_id(connection, checkpoint_ns)
        set_context_selection(connection, view_id, pending[0][1], selected=True)
        connection.execute(
            "UPDATE execution_steers SET status='applied',assembly_id=?,model_call_id=?,revision=? "
            "WHERE checkpoint_ns=? AND execution_id=? AND operation_id=? AND status='pending'",
            (snapshot.assembly_id, snapshot.model_call_id, self._next_input_revision(connection),
             checkpoint_ns, snapshot.execution_id, pending[0][0]),
        )

    def settle_pending_steers(self, connection: sqlite3.Connection, execution_id: str, *,
                              reason: str, checkpoint_ns: str = "") -> None:
        """由原停止／恢复事务结算，不以读回执驱动状态变化。"""
        pending = connection.execute(
            "SELECT operation_id FROM execution_steers WHERE checkpoint_ns=? "
            "AND execution_id=? AND status='pending'", (checkpoint_ns, execution_id),
        ).fetchall()
        for (operation_id,) in pending:
            connection.execute(
                "UPDATE execution_steers SET status='not_applied',reason=?,revision=? "
                "WHERE checkpoint_ns=? AND execution_id=? AND operation_id=?",
                (reason, self._next_input_revision(connection), checkpoint_ns, execution_id, operation_id),
            )
