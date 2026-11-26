"""原 execution 内补充输入的权威回执；正文仍归 canonical item。"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal


class SteerConflictError(ValueError):
    """操作身份或精确目标与已提交事实冲突。"""


class SteerPendingError(RuntimeError):
    """准备的请求尚未包含原 owner 等待采用的队首输入。"""


class SteerModelRestart(BaseException):
    """模型局部收尾后让原图重进安全边界，不作为 Provider 错误回退。"""


@dataclass(frozen=True, slots=True)
class ExecutionSteerReceipt:
    operation_id: str
    session_id: str
    thread_id: str
    execution_id: str
    job_id: str
    turn_id: str
    message_id: str
    item_id: str
    submission_hash: str
    status: Literal["pending", "applied", "not_applied"]
    revision: int
    created_at: str
    reason: str | None = None
    assembly_id: str | None = None
    model_call_id: str | None = None


@dataclass(frozen=True, slots=True)
class ExecutionSteerSnapshot:
    revision: int
    pending: tuple[ExecutionSteerReceipt, ...]
    queued_user_input: bool
