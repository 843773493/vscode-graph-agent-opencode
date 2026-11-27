## 1. 声明与安装

- [x] 1.1 开放 themes 合同，迁齐 proto/生成结构与安装校验。
- [x] 1.2 实现鉴权包内背景读取，制作雪山湖泊纯声明主题包。

## 2. Workbench 热切换

- [x] 2.1 接通原选择器、profile 设置、配色 overlay 和唯一背景 owner，覆盖取消、关闭及身份失效。
- [x] 2.2 完成全工作台背景与有限毛玻璃表面效果。

## 3. 验证与复审

- [x] 3.1 验证真实安装、非法包拒绝，完成协议一致性与相关静态检查。
- [x] 3.2 完成真实 Workbench 安装、选择、关闭、重开和连续切换，记录完整耗时及截图。
- [x] 3.3 完成 Web 构建与类型检查，最小充分实现复审并修复范围内 P2。

验收：`test_plugin_themes.py` 的 `run-74ee3cc68b6e` 完成真实安装和页面场景；20 次完整切换 p95 774ms、max 1038ms，47 次库存暖读 p95 45ms、max 76ms。主题定向 Python 7 项、客户端 15 项通过，最新 Web 构建、Workbench 类型检查、Ruff、Pyright、协议生成一致性及基于 HEAD 的 breaking 检查通过。临时检查原件位于 `out/tests/temp/2026/11/27/gateway_theme_plugin/artifacts/`。

范围外遗留：扩展运行整个 `tests/unit/gateway/theme/` 得到 104 failed / 11 passed；失败用例要求原生路径脱敏及旧错误摘要，与本次未改动的 `failure_detail` 链不一致。保留 `gateway-theme-tests-01.log`，没有放宽这些断言或扩展修改错误处理。
