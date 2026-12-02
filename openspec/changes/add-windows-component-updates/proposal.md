## Why

Windows 完整安装包约 797 MiB。现有覆盖安装已能跳过未变化组件的解包，但用户下载新版时仍需取得整个离线包。发布端需要按组件交付，才能让小版本更新同时减少下载和磁盘写入。

Linux 的 npm 平台包目前也下载并解压整个运行时归档，运行时跟随 npm 包目录更新。通过 npm 给 Linux 和 macOS 分发 BoxTeam 时，同样需要复用未变的运行环境，并让 npm 更新与已经运行的 BoxTeam 实例分开。

## What Changes

- Windows x64 桌面安装版提供检查更新、下载和退出并安装。先展示目标版本和预计下载量，用户确认后才进入停机和替换。
- 正式发布从同一候选生成各平台可独立下载的组件和签名版本清单。Windows 桌面同时生成完整离线 EXE。应用单独更新时复用已安装的相同运行环境。
- 在线更新与离线安装共用 Windows 安装执行器、实例停止和替换回滚流程。安装失败明确报告阶段，用户配置、凭据和工作区数据仍由原有模块管理。
- 保留离线首装、覆盖安装和同版本修复。首期在线更新面向有可核对安装记录、符合升级条件的 Windows x64 桌面安装。
- Linux x64 GNU 和 macOS arm64 / x64 支持 `npm install -g boxteam`。npm 选择精确版本，BoxTeam 按清单准备缺少的组件。已在运行的进程继续读取原版本的资源，用户在显式重启时启用新版。

## Capabilities

### New Capabilities

- `windows-component-updates` 定义 Windows 桌面版的在线更新交互、离线装配和共享安装事务。

### Modified Capabilities

- `packaged-runtime-distribution` 定义跨平台的组件发布与校验，以及 Linux、macOS 的 npm 安装准备和组件回收。
- `runtime-launcher` 定义 npm 运行时代的实例归属、显式切换与失败恢复，并统一已安装发行的 Node 解析规则。

## Impact

涉及运行时发布流水线、npm 平台包和安装脚本、Launcher 生命周期、Windows 安装执行器及 Electron 本机更新入口。macOS 的 npm 发行需要新增原生后端运行时构建与发布验证。组件由静态文件源分发。
