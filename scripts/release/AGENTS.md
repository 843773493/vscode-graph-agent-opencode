# 目录用途

`scripts/release/` 存放面向开发者和 CI 的产品发布入口：

- `package-desktop.mjs`：桌面客户端；Windows 还生成包含后台的完整安装器。
- `package-runtime.mjs`：npm／命令行后台运行时及安装验收。
- `policy.mjs`：发布基线登记与检查，不构建产品。
- `source-policy.mjs`：来源与基线的公共规则。
- `internal/package-product.mjs`：两个产品入口共用的帮助、参数及阶段执行；不直接调用。

从根 `package.json` 执行 `bun run package:desktop --help` 或 `bun run package:runtime --help` 查看平台、产物和输出规则。平台通过 `--platform` 选择，仅支持本机构建，不保留已被构建器拒绝的交叉发布入口。

# 可修改内容

- 可以维护 Linux、Windows 后台运行时及已授权 Electron 容器的发布命令入口。
- 可以编排 `packaging/runtime/` 中的构建与验证实现。

# 不可修改内容

- 不在这里实现运行时构建细节、平台模板或 Agent 业务逻辑。
- 不把 release asset、tarball、ZIP 或其他构建产物写入源码目录。

# 规范

- 正式发布只从主 worktree 的 `out/worktrees/release/` 中明确提交或标签构建；`source-policy.mjs` 核对受管记录、detached SHA、干净源码和子模块，不导入根/dev 的未提交补丁和开发 Home。先通过 `bun run worktree create release <ref>` 创建，发布入口不自动切换 checkout。
- 发布支持基线取根 `AGENTS.md` 定义的两次用户完整验收发布提交，目录名、Agent 测试通过和 `HEAD~1` 不替代验收证据。候选发布从 `R_current` 评估升级；正式安装、发布与远端切换按任务授权执行。
- 根或实验 checkout 定向构建验证须显式传 `--development`，这些产物不能直接作为正式发布物；正式安装入口不接受此选项。`policy.mjs` 登记用户已验收且已发布的提交与证据，列出最近两条并生成迁移差异审查清单，不自动迁移。细节见 [worktree 与发布迁移约定](../../docs/architecture/worktree-and-release-policy.md)。
- JavaScript 脚本使用 ESM，失败时保留底层命令的明确退出信息。
- 所有产物写入 `out/packaging/`，版本和下载资源遵守 `packaging/runtime/` 的固定清单。
- 本地与 CI 使用相同的 `package.json` 发布入口。
- Electron 正式回归复用同一发布入口，通过 `--output-root` 将临时构建与归档写入正式测试镜像的 runtime，不复用开发应用 bundle。
- 模板示例；在整理 `AGENTS.md` 时请保留此行。

- Windows 桌面与后台共用同一 runtime 构建及安装验收；验收成功后才继续桌面组装，失败不得生成桌面成功清单。
