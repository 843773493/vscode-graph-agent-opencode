## 1. 通道贡献与收发注册

- [x] 1.1 沿原 manifest／requires 增加 Gateway-only channels v1，贯通同插件服务引用、公开协议／SDK 和生成一致性；不扩展无关插件能力。
- [x] 1.2 在现有插件 listener／认证／生命周期内实现激活时登记处理者、发布有类型接收事件和 Gateway 调用发送；账号首次显式启动及正常生命周期恢复才连接，普通操作不拉起插件，不另开宿主、端口或全局 hook 总线。
- [x] 1.3 接入统一设置通道入口及停止状态的声明查询；基本身份和声明在原发布／实例边界校验，不逐事件重验整包。

## 2. QQ／飞书账号与连接

- [x] 2.1 一个 Node 插件包提供两个 provider，核实并固定 SDK 版本及公开代理接口；Bun 准备完整依赖、目标发行 Node 运行，安装器不现场下载或执行任意 hook。
- [x] 2.2 沿原 Gateway 参数／私有输入／CAS 保存多账号和 connect_enabled；同 provider 稳定平台身份不可重复新增，换秘密保留 account_id／绑定，换机器人新增账号；候选秘密仅在操作内存持有，允许受保护密码输入，保存后不回显，不另建凭据库或持久注册流程。
- [x] 2.3 实现 QQ 官方扫码、取消／过期／拒绝、确认保存及已有应用凭据入口，保存不自动连接。
- [x] 2.4 实现飞书官方 PersonalAgent 扫码及平台规定的有限轮询、确认保存，复用同一账号合同，不以已有凭据冒充扫码验收。
- [x] 2.5 完成双平台账号启停、真实状态和私聊／群聊可信 @过滤（含 QQ 官方群 @事件），过滤自身及平台标明的机器人消息；沿官方 SDK 接收与确认合同，不覆盖内部 ACK／序号／心跳实现，停止一个账号不影响其他账号。

## 3. 小型控制数据与会话绑定

- [x] 3.1 绑定和必要近期来源／投递记录复用 Gateway state 现有 KV／事务及结构版本，发现列表和预览使用有界内存；不预设新表、索引、迁移或专用回收任务。
- [x] 3.2 实现待绑定列表和真实会话树右键对话框，固定节点目标 Gateway／Workspace／Session／Thread，只列同 Gateway 通道及原路由可达 Workspace；普通 Session 解析 main Thread，folder 不可绑定，绑定前不执行、绑定后不回放。
- [x] 3.3 完成单聊天唯一目标、同 Thread 多聊天及绑定／解绑 CAS；新增／改绑核新目标访问，解绑不依赖旧目标在线；成功替换完整权威结果、冲突补读，绑定界面说明群成员触发与原审批范围。

## 4. 原执行与输出事件闭环

- [x] 4.1 接入原精确 Thread 消息入口、operation 身份及原执行队列，转发前保存最小身份／冻结目标关联，结构化来源沿 CSM 封装；目标来自 Gateway 绑定，不信任插件或用户 metadata 提供的路由，不复制 Backend 准入检查。
- [x] 4.2 Gateway 仅为待回复 Turn 消费原持久消息事件，在终态读取 canonical 回复及原展示投影，失败／取消／空回复同样结清，经已注册 provider 回原聊天；不修改 response_mode、不在 Agent 加平台分支，不另建正文或输出总线。
- [x] 4.3 实现平台必要长文本分段、delivery 结果和在途改绑／解绑结清；遵守已核实的回复期限／次数，未发完显示真实部分结果，不自动转主动消息；发送准入核绑定，变化沿取消信号停止后续发送，不逐段重做全套预检。
- [x] 4.4 区分明确未接收和转发后接收结果 unknown，不提供离线积压；仅异常／断线恢复时查询精确操作。原近期记录事务保证 delivery 只开始一次，已开始但无回执记 unknown 且不重放，尚无分段开始的有效在途 Turn 可继续一次交接；部分发送中断或 unknown 停止剩余发送，近期结果按数量清理，不新增 inbox／outbox。

## 5. 实时状态与现有生命周期

- [x] 5.1 通道／发现／绑定接入原快照及 Gateway realtime，内部 NDJSON、页面 JSON；观察由原 owner 共享，关闭页面不停止通道，空闲不轮询。
- [x] 5.2 迁齐停止、停用、更新、卸载和重启，沿原实例失效信号撤注册、结清本账号后续发送与观察、等待实际持有资源退出；保留已接收执行，重新启动不补发已因停止结清的回复；正常换代复用原实例接管及观察交接，不新增全域退出证明或恢复框架。

  账号停止／重启、插件停用、正式版本更新及持久状态恢复已有实测；接管后账号状态沿原 reconcile 补齐，定向测试核同参数只协调一次、不重建连接。最终源码的真实 Launcher generation 换代集成通过（1 passed，49.49s）：旧 Gateway 实际退出、插件 instance 保持不变、连接 starts=1/stops=0、事件观察仅一份、新 owner connected，换代前已接收 Turn 的回复恰好投递一次。证据：`out/tests/integration/gateway/test_gateway_channel_handoff/runs/run-675dfdc4e8c2/nodes/node-894160766763/artifacts/handoff-evidence.json`。
- [x] 5.3 留存账号可查看不可用原因并显式解绑／删除，更新保留稳定身份，卸载遵守原运行／包引用冲突；秘密和会话清理继续归原 owner，不建立影子引用账本。

  最终源码的真实卸载集成通过（1 passed，46.91s）：运行时与配置引用分别阻止卸载；停用并移除 runtime 绑定后正式卸载，账号呈 unavailable、原聊天绑定与私有输入保留；显式解绑／删除只清原 owner 数据，Workspace 经产品入口生成的会话历史保持一致。证据：`out/tests/integration/gateway/test_gateway_channel_removal/runs/run-6a729ab583b0/nodes/node-14740f57bd53/artifacts/channel-removal-evidence.json`。

## 6. 复用闭环的必要验收

- [x] 6.1 复用现有真实 Gateway／Workspace／Workbench 装具、不可变插件包和 model_stream 建立定向闭环；隔离 Home／端口／工作区，保留原始证据并带进程外超时／内存保护。同一装具用另一个独立最小测试插件证明核心页面／路由无插件 ID 分支，不仅验证首包内第二 provider。
- [x] 6.2 按用户授权仅将 Kunlun 的 QQ／飞书测试应用凭据复制到当前忽略的 .env，使用 BOXTEAM_TEST_QQ_APP_ID／BOXTEAM_TEST_QQ_APP_SECRET／BOXTEAM_TEST_FEISHU_APP_ID／BOXTEAM_TEST_FEISHU_APP_SECRET；.env.example 只加空占位，真实值不进 Git、日志或发行包。
- [ ] 6.3 用已有真实应用验证 QQ 私聊、QQ群 @、飞书私聊、飞书群 @的发现／右键绑定／重新发送／原执行／App 回复，保留实际身份和结果，平台实测不随普通回归重复联网。

  2026-11-26：扫码新建的 QQ／飞书账号均已真实发现私聊、经 Workbench 会话树绑定并执行原 Thread。QQ 已发送且用户确认收到；飞书原私聊执行完成，但平台以 `99992402` 拒绝超长 uuid。源码已修正，后续真实群聊发送已验证修复；私聊修复后的新消息尚未单独复测，保持此项未完成，不以重放原消息替代。原件位于 `out/tests/temp/2026/11/26/gateway_channel_plugins_platform/artifacts/manual-response-investigation-{snapshot,history}.json`。

  同日经正式安装及配置 CAS 更新插件至 0.1.3，QQ／飞书均恢复 connected，2 个账号与2条绑定保持原身份，原2条 delivery 无新增或重放。更新证据为同目录 `post-plugin-0.1.3-update-evidence.json`；连接恢复和插件更新不替代飞书修复后的真实发送验收。

  同日用户将两个机器人加入群聊：普通消息不触发，群 @后均被真实发现，并经 Workbench 会话树右键绑定。第一次执行遇到旧开发验收会话缺少当前 `execution_steers` 表；保留原历史和 unknown 结果，未增加开发数据库兼容、未重放消息。随后经产品入口创建当前格式会话并先用真实模型验证回复，再经工作台改绑；用户各发一条「测试」，两个独立 Turn 均 completed、平台均 sent 且各发送一段，用户确认两个 App 群聊都收到回复。核对 canonical 用户正文、来源身份、精确 operation／Turn 及绑定目标一致，原投递结果保持不变。证据：同目录 `real-group-acceptance-evidence.json`；工作台绑定证据：`current-session-group-binding.json` 和 `current-session-group-binding.png`。TODO 仅剩飞书私聊修复后的独立收发复测。

- [x] 6.4 分别完成 QQ 和飞书真实手机扫码、确认保存与启动；人工步骤或权限未完成就保持未完成，不以已有凭据收发代替。
- [x] 6.5 在上述闭环中定向覆盖重复账号／消息、响应丢失、改绑、失败／取消／空回复、回复额度耗尽、停止后不补发、Workspace 离线不补跑及未知发送不重放；用两个独立浏览器上下文验同步／单端关闭／断线恢复，核连接和观察源不翻倍，不扩成全部条件的排列组合。

  最终源码的异常闭环集中通过（2 passed，167.90s）：真实执行失败、取消及连续空响应有限重试后结清；长回复按平台额度只发可发送前缀并报告 partial；正式非默认 Workspace 停止后 not_received、恢复不补跑；平台 unknown 后账号停止／启动不重放。证据：`out/tests/integration/gateway/test_gateway_channel_outcomes/runs/run-3bdb281bc6b7/nodes/node-eed4f3175af1/artifacts/channel-terminal-outcomes.json` 和同 run 的 `nodes/node-c3cbecb41626/artifacts/channel-recovery-outcomes.json`。其余来源幂等／丢响应／在途改绑沿定向通道测试验证；双独立 BrowserContext 的真实 Workbench 验收已通过（1 passed，63.06s），证据：`out/tests/integration/clients/web/test_gateway_channels/runs/run-82bf1326b39d/nodes/node-2d90b5a0c1cd/artifacts/browser-result.json`。这些自动化结果不替代 6.3 的真实平台收发缺口。
- [x] 6.6 复用真实工作台闭环采集至少20个未筛选暖读样本、首次读取及实际可操作 UI 终点，记录规模、request_id 和 p50／p95／max，遵守原完整预算；普通读取不新增网络探测、历史扫描或 hash，无相关变化不重复长跑。

## 7. 最小充分实现收口

- [x] 7.1 完成受影响 Python 静态检查、真实 TS 类型检查、协议生成一致性和 bun run --cwd src/clients/web build；只补验实际受影响范围。
- [x] 7.2 复审并删除额外预检、兼容／备用通道、重复状态和无依据持久化；新增源码目录补四段式 AGENTS.md。核三个 delta spec 与必要证据一致并严格校验，未完成验收不勾选，不自动同步或重启他人实例。

  收口复审修复五项明确 P2：仍保留发送回执时保护原来源去重，避免发现流量挤掉来源后覆盖回执重发；旧 Gateway 关闭只结清自己持有的发送，不全局改写新代发送；停止期望账号忽略迟到的 connecting／connected 状态；重复观察不能结清另一 owner 已开始的 segment；迟到的 Workspace 接收回执不能复活已停止的投递或重复开启回复观察。全部复用原 KV 状态转换，不新增账本、锁表或跨代恢复框架。最终 channel 单元 46 passed，18.79s，证据：`out/tests/conftest/runs/run-304bfa117dd4/artifacts/pytest-session.json`。前两项修复前失败原件位于 `out/tests/temp/2026/11/26/gateway_channel_plugins/artifacts/channel-{source-prune,close-handoff}-before.log`。

## 8. 统一通道管理交互重设计

- [x] 8.1 以动态接入／账号／聊天层级替换平铺列表，合并发现与绑定，支持搜索筛选、账号独立反馈与原生次要操作菜单，完整身份和投递记录收进详情。
- [x] 8.2 独立授权对话框直达扫码、原位重开及凭据确认保存；绑定对话框显示明确目标和类型，未选不可提交，保留 CAS 冲突行为并接通打开原 Thread。
- [x] 8.3 迁齐中英文及真实 Workbench 驱动，完成类型检查、构建、双客户端绑定执行闭环和普通／窄布局明暗截图，复审最小充分实现。

  界面重设计验收（2026-11-26）：真实 Gateway／Workspace／双独立 BrowserContext 闭环通过，1 passed，72.08s；覆盖扫码直接开始、过期原位重开及取消、密码不回填、显式保存／启动、聊天合并与搜索筛选、选择冻结后的 CAS 冲突及显式重新选择、原执行／回复、单端关闭与重连、原生账号菜单和打开原 Thread。20 个未筛选暖样本的 UI p95=97.11ms、max=121.79ms，HTTP p95=32.27ms、max=40.04ms，首次可操作 UI=1350.70ms，页面异常为空。证据与普通／窄布局明暗主题截图：`out/tests/integration/clients/web/test_gateway_channels/runs/run-ebaa611a8f4c/nodes/node-2d90b5a0c1cd/artifacts/`。7 项定向组件测试、Web／Workbench 真实类型检查及完整 Web 构建通过；记录位于 `out/tests/temp/2026/11/26/channel_ui_redesign/artifacts/`。此次使用测试插件验证交互，不替代 6.3 的真实平台私聊复测。
