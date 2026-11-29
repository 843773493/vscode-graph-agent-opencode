# 目录用途

保存跨配置文件、数据库或身份资源的显式维护操作及其预检、提交和恢复逻辑。

# 可修改内容

- 可以维护跨资源迁移、只读预检、备份、提交和恢复流程。

# 不可修改内容

- 普通配置 loader 不执行迁移；受支持旧版本由启动／升级生命周期在停止原 writer 后调用本目录既有 owner。
- 不在这里复制各数据库 owner 的 SQL、schema 或业务写入实现。

# 规范

- `session_history.py` 只协调固定实验来源的 catalog／control／rollout／Trace 候选，复用原 journal、CAS、备份和 Workspace ownership；丢弃计数及来源 SHA 写入迁移报告，普通运行不双读。显式恢复用 `uv run python -m configs.maintenance.session_history --workspace <绝对路径> --restore`，不自动反转回退方向。
- 固定实验来源的显式离线目标为 catalog v12、control v20、rollout v28 和 Trace SQLite v3。缺少从这些版本到当前运行结构的完整链时，自动启动在写入前拒绝，显式离线转换和原备份恢复仍可执行。
- 受支持且无需取舍的迁移由生命周期自动触发，显式命令保留预检、选择及恢复用途；两者复用原资源 owner 的写入与并发合同，不维护两套实现。
- 缺少来源证据或发现冲突时明确失败；不猜测来源、不静默择一。
- `session_history --queue-dispatch` 仅处理用户明确授权的 dev control v20／rollout v34，复用本模块的 ownership、备份、候选和 CAS 发布；使用独立的原格式 journal，避免覆盖更早的历史转换回执。它不接入自动启动迁移，`--restore` 沿同一入口恢复。
- `session_history --thread-selection` 处理已核验的 dev catalog v13 和 control v22 主 Thread 来源。先生成并校验控制库候选，再发布移除 Session 选择字段后的 catalog。复用原维护入口的停写、备份、发布和恢复。
- `session_history --graph-binding SESSION_ID` 只升级明确选中的、执行已结算的主 Thread Graph selector 18→19。`--preview` 只读，预检和正式迁移都用控制库 owner 核对 v23，正式迁移在原 Workspace 停写锁与控制库写事务内执行校验和备份。
- `configs.maintenance.model_plans` 仅转换用户授权的 dev v4 配置、catalog v12、control v21 和 rollout v35。停写后复用原配置发布原语，已结算回执和正文由其所属 owner 保留；`--preview` 检查独立候选，`--restore` 只恢复原冻结资产。
