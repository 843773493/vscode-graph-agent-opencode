# 目录用途

`app/gateway/channels/` 是 Gateway 外部聊天通道的唯一领域 owner，负责插件运行注册、账号投影、
有限注册 flow、聊天发现、会话绑定、近期交接／投递事实及 Workspace 结果回送。

# 可修改内容

- 可以维护通道控制面的 KV 状态、插件 listener 调用、Workspace 精确消息交接和公开快照。
- 可以复用原 Gateway 配置、私有输入、registry 路由、realtime 与插件生命周期 owner。
- 可以维护本目录四段式 `AGENTS.md` 和对应 Gateway 聚焦测试。

# 不可修改内容

- 不得直接读写 Workspace `.boxteam/`，不得建立第二执行队列、消息正文库、账号配置副本或秘密库。
- 不得新增通道宿主、端口、数据库表、索引、常驻轮询、离线 inbox/outbox 或未知发送重放。
- 不得按首个包、插件、QQ 或飞书 ID 分支；平台差异必须留在已注册 provider handler 内。

# 规范

- 账号唯一事实来自原插件参数；绑定和近期小型事实只使用 `gateway_config` KV 的单事务 owner。
- 稳定 provider/chat/account/binding key 排除 package version，实际调用必须重新解析当前实例版本。
- 先撤新输入、发送和观察准入，再沿原插件／Workspace owner 结清资源；失败必须明确暴露。
- 绑定写入执行 revision CAS；普通暖读不得联网、扫历史、重验整包或重算正文 hash。

