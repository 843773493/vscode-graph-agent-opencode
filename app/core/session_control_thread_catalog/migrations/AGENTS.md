# 目录用途

保存所属 Session/导航存储 owner 的静态 SQLite 表、索引与触发器定义。

# 可修改内容

- 该 owner 显式登记的结构与迁移 SQL。
- 已核验的 Graph selector 版本转换，复用原控制库事务。

# 不可修改内容

- 不自行连接数据库、提交事务或复制 Python 数据转换/业务逻辑。
- 不保留同一 DDL 的 Python 内联副本。

# 规范

- UTF-8 编码，由所属 Python 模块显式加载，执行方式及顺序保持原合同。
- 修改既有结构须遵守所属数据库的版本/拒绝策略，本目录不提供隐式升级。
- `v18_sqlite_to_v19_sqlite.py` 中版本号指 Graph selector。`436395bfd` 固定 Graph 18 的来源，转换要求控制库已经是 v23，只升级精确匹配的主 Thread 四字段。普通运行不调用。
