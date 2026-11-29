"""显式升级 Graph selector 18→19，SQLite 表结构保持原版本。"""

import sqlite3

SOURCE_GRAPH_COMMIT = "436395bfd48c5558ea8acdd14d7cfdeb11292f69"
CONTROL_SCHEMA_VERSION = 23
_CAPABILITY_HASH = "sha256:c5c064f94d290eed5e016d92c45dd5e1acd6a43753e9fd48296f031412f0b870"
SOURCE_BINDING = (
    "deep-agent", 18, "sha256:0ca1a44d9bc22f190529165c3e7e8bf31add82bb7a84d78f077e6d436ec9dd69", _CAPABILITY_HASH,
)
TARGET_BINDING = (
    "deep-agent", 19, "sha256:8f30989b43be4afa2270e94e611aefb62726e50736eb506e2a5a0dbc362fec3a", _CAPABILITY_HASH,
)


def needs_upgrade(connection: sqlite3.Connection, thread_id: str) -> bool:
    row = connection.execute(
        "SELECT graph_id,graph_revision,graph_schema_hash,capability_profile_hash "
        "FROM thread_catalog WHERE thread_id=? AND kind='main'", (thread_id,),
    ).fetchone()
    if row is None:
        raise ValueError(f"找不到已登记的主 Thread: {thread_id}")
    if tuple(row) == TARGET_BINDING:
        return False
    # TODO：此开发来源退出支持后删除显式转换，仅接受该提交冻结的 selector。
    if tuple(row) != SOURCE_BINDING:
        raise ValueError(f"主 Thread 的 Graph 绑定不匹配已核验的 18→19 来源: {thread_id}")
    return True


def upgrade_graph_binding(connection: sqlite3.Connection, thread_id: str) -> None:
    """在调用方持有的写事务中，只修改已核验的主 Thread selector。"""
    if not connection.in_transaction:
        raise RuntimeError("Graph 绑定转换需要原控制库写事务")
    changed = connection.execute(
        "UPDATE thread_catalog SET (graph_id,graph_revision,graph_schema_hash,capability_profile_hash)=(?,?,?,?) "
        "WHERE thread_id=? AND kind='main' "
        "AND (graph_id,graph_revision,graph_schema_hash,capability_profile_hash)=(?,?,?,?)",
        (*TARGET_BINDING, thread_id, *SOURCE_BINDING),
    ).rowcount
    if changed != 1 or needs_upgrade(connection, thread_id):
        raise RuntimeError(f"Graph 绑定更新未通过校验: {thread_id}")
