"""执行队列只保存已准入输入的调度引用，不持有消息正文。"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, NamedTuple

from app.domain.itemized.execution_admission import (
    ExecutionAdmissionCursor,
    ExecutionBinding,
    InternalExecutionIntent,
    TurnExecutionIdentity,
)

QueueDispatchPolicy = Literal["after_execution", "after_execution_interrupt"]
QueueDispatchBoundary = Literal["idle", "execution_finished", "execution_interrupted"]
ExecutionQueuePhase = Literal["queued", "claimed", "started", "terminal"]


class TurnExecutionState(NamedTuple):
    job_id: str
    execution_id: str
    phase: ExecutionQueuePhase
    outcome: str
    pause_execution_id: str | None


class MessageSubmissionConflictError(ValueError):
    """同一消息操作身份不能对应另一份输入。"""


class QueueOrderConflictError(RuntimeError):
    """领取或排序期间队列已被其他已提交操作推进。"""


@dataclass(frozen=True, slots=True)
class ExecutionQueueInput:
    """准入事务冻结的调度信息；后续 policy 更新不改写该输入。"""

    execution_binding: ExecutionBinding
    message_id: str
    agent_id: str
    model_plan_id: str
    queue_dispatch_policy: QueueDispatchPolicy
    gateway_id: str | None
    request_id: str | None
    created_at: str
    # 普通消息操作复用 admission key；hash 只校验同身份的原始请求，不复制正文。
    submission_hash: str | None = None
    # 提交方显式将持续任务设为后台；其余按 execution binding 区分用户输入和内部通知。
    # background 只影响下一项领取，不抢占正在运行的执行。
    background: bool = False

    def __post_init__(self) -> None:
        if not isinstance(self.execution_binding, (TurnExecutionIdentity, InternalExecutionIntent)):
            raise TypeError("队列输入必须携带完整 execution binding")
        if (isinstance(self.execution_binding, InternalExecutionIntent)
                and self.execution_binding.derived_reference is not None):
            raise ValueError("摘要派生 execution 不得进入普通 Agent Job 队列")
        for name in ("message_id", "agent_id", "model_plan_id", "created_at"):
            value = getattr(self, name)
            if not isinstance(value, str) or not value:
                raise ValueError(f"队列输入 {name} 必须是非空字符串")
        for name in ("gateway_id", "request_id"):
            value = getattr(self, name)
            if value is not None and (not isinstance(value, str) or not value):
                raise ValueError(f"队列输入 {name} 必须是非空字符串或 None")
        if self.queue_dispatch_policy not in {"after_execution", "after_execution_interrupt"}:
            raise ValueError("队列输入 queue_dispatch_policy 非法")
        if isinstance(self.execution_binding, InternalExecutionIntent) and self.execution_binding.message_id != self.message_id:
            raise ValueError("队列输入与 internal message identity 不一致")
        if not isinstance(self.background, bool):
            raise TypeError("队列后台优先级必须是布尔值")
        datetime.fromisoformat(self.created_at)

    @classmethod
    def from_dict(cls, value: Mapping[str, object]) -> ExecutionQueueInput:
        binding = value.get("execution_binding")
        if not isinstance(binding, dict):
            raise TypeError("队列输入缺少 execution binding")
        identity = TurnExecutionIdentity if "turn_id" in binding else InternalExecutionIntent
        return cls(**{**value, "execution_binding": identity(**binding)})


@dataclass(frozen=True, slots=True)
class ExecutionQueueRecord:
    """原 admission cursor 与调度 claim 的只读投影。"""

    cursor: ExecutionAdmissionCursor
    input: ExecutionQueueInput
    queue_dispatch_policy: QueueDispatchPolicy
    phase: ExecutionQueuePhase
    claim_owner: str | None
    claim_generation: int
    updated_at: str
    outcome: str
    # 仅由原准入事务确定，恢复和策略变更不重新授予。
    idle_eligible: bool
    queue_position: int = 0
    priority: int = 0
    turn_started_at: str | None = None
    task_trigger: str | None = None
    reorderable: bool = False

    def __post_init__(self) -> None:
        if not isinstance(self.idle_eligible, bool):
            raise TypeError("执行队列空闲准入资格必须是布尔值")
        if self.queue_dispatch_policy not in {"after_execution", "after_execution_interrupt"}:
            raise ValueError("执行队列 policy 非法")
        if self.phase not in {"queued", "claimed", "started", "terminal"}:
            raise ValueError("执行队列 phase 非法")
        if not isinstance(self.claim_generation, int) or isinstance(self.claim_generation, bool) or self.claim_generation < 0:
            raise ValueError("执行队列 claim generation 非法")
        if self.phase in {"claimed", "started"} and (not self.claim_owner or self.claim_generation < 1):
            raise ValueError("活动执行队列缺少 claim owner/generation")
        if self.phase == "queued" and (self.claim_owner is not None or self.claim_generation != 0):
            raise ValueError("未领取执行不得携带 claim")
        if (self.phase == "terminal") != (self.outcome != "unknown"):
            raise ValueError("执行队列 phase 与 canonical outcome 不一致")


@dataclass(frozen=True, slots=True)
class ExecutionQueuePause:
    """Thread 暂停意图；原执行终态仍从 executions 读取。"""

    session_id: str
    thread_id: str
    pause_id: str
    execution_id: str | None
    outcome: str | None


@dataclass(frozen=True, slots=True)
class ExecutionQueueSnapshot:
    records: tuple[ExecutionQueueRecord, ...]
    revision: int
    pause: ExecutionQueuePause | None = None


class ExecutionQueueDispatch(NamedTuple):
    phase: ExecutionQueuePhase
    outcome: str
    queue_dispatch_policy: QueueDispatchPolicy
    active_job_id: str | None
    queued_job_ids: tuple[str, ...]
    revision: int


@dataclass(frozen=True, slots=True)
class ExecutionCompletion:
    """原终态提交的只读引用，不复制执行正文或当前可变状态。"""

    commit_id: int
    execution_id: str
    job_id: str
    outcome: str
    request_id: str | None
    # 遍历按首次结束位置推进，精确终态引用可指向之后的控制修正。
    cursor_commit_id: int


@dataclass(frozen=True, slots=True)
class ExecutionCompletionPage:
    records: tuple[ExecutionCompletion, ...]
    through_commit_id: int
