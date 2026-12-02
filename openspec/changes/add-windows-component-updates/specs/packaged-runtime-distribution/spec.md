## ADDED Requirements

### Requirement: 组件发布使用签名固定版本清单

Windows x64 桌面安装版、Linux x64 GNU npm 版和 macOS arm64 / x64 npm 版 SHALL 由固定候选生成对应平台的不可变组件与签名版本清单。清单 MUST 绑定产品、版本、候选提交、平台、架构、必要 ABI、安装协议及组件身份、布局版本、相对安装范围、内容摘要、下载地址、归档大小与归档摘要。组件安装范围 MUST 无重叠且共同覆盖目标运行时所需程序资产。发布 SHALL 先提供组件和固定版本清单，再公布引用它们的安装入口。仍受支持的固定版本及其引用 MUST 保持可取得且内容不可覆写。

#### Scenario: 两次构建的运行环境相同

- **WHEN** 同一发行目标的两个候选使用内容、布局和运行要求相同的 Python、Node 和 Chromium
- **THEN** 各候选引用相同的对应组件身份及内容，客户端能判定这些组件可复用

#### Scenario: 发布失败后重试

- **WHEN** 重试发布发现同名固定组件或清单已存在
- **THEN** 摘要一致时复用现有对象，发生内容冲突时停止发布并保持既有入口

### Requirement: npm 只准备所选精确版本的缺失组件

Linux 和 macOS 的 npm 平台包 SHALL 锁定精确版本清单摘要，并携带验证所需的可信公钥。运行时准备 MUST 核对该清单的签名、摘要、平台、版本、协议及本次使用的组件，并限制归档写入其声明的运行时范围。准备 SHALL 复用已验证且身份匹配的本地组件，在目标完整后原子发布。准备失败 SHALL 报告原因并保持已发布运行时代有效。npm 安装或更新 MUST NOT 停止运行中的 BoxTeam 实例或选择 npm 所选版本以外的版本。

#### Scenario: npm 更新只改了工作台

- **WHEN** 用户通过 npm 更新且新版本只改变工作台及必要版本元数据
- **THEN** 安装只取得改变的组件和必要元数据，无需下载、解包或重写相同的 Python、Node 或 Chromium，原实例仍使用旧运行时代

#### Scenario: npm 固定版本或不运行安装脚本

- **WHEN** 用户固定 npm 版本，且安装脚本被禁用或共享安装环境不适合准备用户安装范围
- **THEN** 首次显式启动使用同一准备入口取得所选版本，并在完整校验后启动该版本，不查询最新渠道选版

#### Scenario: 安装时收到损坏组件

- **WHEN** 缺失组件下载后不符合签名清单的摘要，或者解包无法安全完成
- **THEN** 系统报告准备失败，残缺结果不会成为可启动版本，已运行实例继续使用原资源

### Requirement: npm 运行时代独立存放并有界回收

Linux 和 macOS 的 npm 运行时代及可复用组件 SHALL 存放在用户安装范围内，独立于 npm 目录，发布后保持不可变。回收 MUST 保护准备中、在用及切换恢复所需资产，并有界回收无引用资产。安装与回收 MUST 保留用户配置、凭据及业务数据。npm 包移除后 MUST 仍有明确的停止实例和清理安装资源的方式。

#### Scenario: npm 卸载后回收

- **WHEN** 用户卸载 npm 包并按明确的维护入口停止实例、清理安装资源
- **THEN** 清理核对实际进程归属和引用，在用资产仍受保护，无引用安装资源可移除，用户配置和工作区数据仍可使用

## MODIFIED Requirements

### Requirement: 自包含 Linux Python runtime

Linux x64 GNU 和 macOS arm64 / x64 的 npm 发行运行时 SHALL 提供对应平台的可重定位 Python 3.12、锁定的 Python 依赖、BoxTeam 应用代码、Gateway/Workspace 普通 JSONC 模板和对应 schema。准备完成后启动 MUST NOT 调用系统 Python、uv 或在线安装 Python 依赖。

#### Scenario: 隐藏系统 Python

- **WHEN** 在 PATH 中没有 Python 或 uv 的受支持平台完成 npm 安装和运行时准备
- **THEN** `boxteam` 使用 manifest 声明的 Python 和静态配置资源初始化双配置并启动 Gateway

### Requirement: 打包 Chromium

Linux 和 macOS npm 运行时 SHALL 提供与对应平台及 Playwright 兼容的 Chromium，并在运行时准备完成后直接使用该浏览器。

#### Scenario: 浏览器 smoke test

- **WHEN** Browser Manager 在安装后的运行时中创建浏览器
- **THEN** Browser Manager 启动 manifest 声明的 Chromium，在不下载浏览器的情况下完成基本页面操作

### Requirement: 平台包选择

每个版本 SHALL 只发布一个 `boxteam` 主包，并在已承诺目标的匹配平台包均可获得后公布。主包 SHALL 通过 npm 平台元数据，从精确版本的平台依赖中选择 Linux x64 GNU、macOS arm64、macOS x64 或 Windows x64 的对应包。Linux 与 macOS 平台包 SHALL 依照本规范的组件准备合同提供运行时。Launcher MUST 核对实际 OS、CPU 和适用的 ABI，对不支持目标、匹配平台包缺失和运行时准备失败给出可区分的错误。

#### Scenario: 安装 Linux 或 macOS 平台包

- **WHEN** npm 在 Linux x64 GNU 或受支持的 macOS 架构上安装一个精确版本的 `boxteam`
- **THEN** Launcher 解析本次安装选中的匹配平台包和版本清单

#### Scenario: 运行环境或平台包不匹配

- **WHEN** 当前平台不受支持或匹配的平台依赖被跳过
- **THEN** `boxteam` 报告平台或缺包原因后退出，不搜索系统 Python

### Requirement: 可重定位且经过验证的产物

构建流程 SHALL 在无需复制仓库 `.venv` 的情况下创建独立 runtime staging，保留目标平台的原生布局、执行权限和必要签名。发布前 MUST 在支持组件化 npm 安装的各原生目标上，从不同于构建路径的位置验证运行时准备、双配置初始化、加载、适用的配置迁移及服务生命周期。工作台和浏览器运行时验证 SHALL 使用实际打包资源。

#### Scenario: 重定位 smoke test

- **WHEN** 把构建产物经 npm 安装并准备到不同于构建路径的用户安装范围
- **THEN** Gateway/Workspace 配置初始化、Gateway 健康检查、工作区路由、工作台加载、浏览器启动、后端重启和关闭成功，且运行时不访问源码配置

### Requirement: 可复现的本地与 CI 打包

本地打包和 CI 打包 SHALL 调用同一构建入口，为 Linux x64 GNU 和 macOS arm64 / x64 生成版本匹配的主包、平台包、固定版本清单和可独立传输的组件。产物发布 MUST 由显式发布步骤触发。

#### Scenario: 本地构建包

- **WHEN** 开发者运行文档指定的目标打包命令
- **THEN** 构建生成可经真实 npm 安装的 tarball 和组件产物，并可在不公开发布的情况下验证

### Requirement: 未来独立 Node 扩展点

独立安装产物及 Linux、macOS npm 运行时代 SHALL 随包提供 Node 可执行文件，并使用同一 manifest 字段声明其相对路径。Node 的实际解析遵循 `runtime-launcher`。

#### Scenario: 启动 npm 安装的服务

- **WHEN** 用户通过由 npm 安装的 CLI 启动 BoxTeam
- **THEN** CLI 从目标运行时代启动常驻 Launcher 和 Node 服务，诊断显示该代的 Node 版本

#### Scenario: 独立安装程序组装运行时

- **WHEN** 独立安装程序使用 runtime manifest
- **THEN** 同一 schema 定位内置 Node，Gateway 和工作区服务沿原所有权运行
