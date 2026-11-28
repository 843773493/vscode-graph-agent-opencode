# 目录用途

后台与桌面产品共用的系统安装模板，当前为 Windows NSIS。

# 可修改内容

- 安装、卸载、快捷方式、应用列表和品牌图标声明。

# 不可修改内容

- 不下载、构建或启动后台，不保存图标副本或产品专有模板副本。

# 规范

- 唯一 Windows 模板为 windows.nsi；构建方传入已组装的 INPUTDIR、VERSION 和 OUTPUT。
- 图标读取包内 resources/branding/icon.ico；程序路径按实际安装目录解析。
- 模板纳入 runtime 构建输入指纹，修改后必须验证实际 NSIS 编译。
