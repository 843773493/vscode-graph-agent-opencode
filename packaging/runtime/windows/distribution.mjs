import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BOXTEAM_VERSION } from "../versions.mjs";
import { createZipArchive } from "../../archives/zip.mjs";

export async function buildWindowsDistribution(options) {
  const { standaloneArchive, packageRoot, packageStageRoot } = await stageStandalonePackage(options);
  try {
    const installerArchive = buildWindowsInstaller({ ...options, packageRoot });
    return { standaloneArchive, installerArchive };
  } finally {
    rmSync(packageStageRoot, { recursive: true, force: true });
  }
}

function writeStandaloneLauncherScripts(packageRoot) {
  writeFileSync(
    path.join(packageRoot, "boxteam.cmd"),
    [
      "@echo off",
      "setlocal",
      'set "BOXTEAM_RUNTIME_MANIFEST=%~dp0runtime\\runtime-manifest.json"',
      '"%~dp0runtime\\node\\node.exe" "%~dp0launcher\\bin\\boxteam.mjs" %*',
      "exit /b %ERRORLEVEL%",
      "",
    ].join("\r\n"),
  );
  writeFileSync(
    path.join(packageRoot, "boxteam-doctor.cmd"),
    [
      "@echo off",
      "setlocal",
      'set "BOXTEAM_RUNTIME_MANIFEST=%~dp0runtime\\runtime-manifest.json"',
      '"%~dp0runtime\\node\\node.exe" "%~dp0launcher\\bin\\boxteam.mjs" doctor %*',
      "exit /b %ERRORLEVEL%",
      "",
    ].join("\r\n"),
  );
  writeFileSync(
    path.join(packageRoot, "README.txt"),
    [
      "BoxTeam Windows x64 便携版",
      "",
      "运行：双击 BoxTeam.exe；也可以在 PowerShell 中执行 .\\boxteam.cmd。",
      "诊断：双击 BoxTeamDoctor.exe，或执行 .\\boxteam-doctor.cmd --json。",
      "",
      "本目录已经包含 Node、Python、Web UI 和 Chromium，无需安装 npm、Node、Python 或 Bun。",
      "安装版默认安装到 C:\\Program Files\\BoxTeam，可在安装器中选择其他目录。",
      "请保持目录结构完整；配置和运行日志默认写入当前用户的 .boxteams 目录。",
      "",
    ].join("\r\n"),
  );
}

async function stageStandalonePackage({ projectRoot, runtimePackageRoot, launcherPackageRoot, standaloneRoot, stageRoot, run }) {
  const standaloneDirectoryName = `boxteam-runtime-windows-x64-${BOXTEAM_VERSION}`;
  // NSIS 无法读取超过 Windows MAX_PATH 的递归输入，独立包直接生成到短的物理临时目录。
  const physicalProjectRoot = realpathSync.native(projectRoot);
  const packageStageRoot = mkdtempSync(path.join(path.parse(physicalProjectRoot).root, "bt-"));
  const packageRoot = path.join(packageStageRoot, standaloneDirectoryName);
  const runtimeRoot = path.join(packageRoot, "runtime");
  const launcherRoot = path.join(packageRoot, "launcher");
  const standaloneArchive = path.join(
    standaloneRoot,
    `${standaloneDirectoryName}.zip`,
  );
  try {
    rmSync(packageRoot, { recursive: true, force: true });
    rmSync(standaloneArchive, { force: true });
    mkdirSync(standaloneRoot, { recursive: true });
    cpSync(runtimePackageRoot, runtimeRoot, { recursive: true });

    const npmManifest = JSON.parse(
      readFileSync(path.join(runtimePackageRoot, "runtime-manifest.json"), "utf8"),
    );
    writeFileSync(path.join(runtimeRoot, "runtime-manifest.json"),
      `${JSON.stringify({ ...npmManifest, distribution: "standalone" }, null, 2)}\n`);
    cpSync(launcherPackageRoot, launcherRoot, { recursive: true });
    // 便携版已有内置 runtime，仅安装 Launcher 依赖及其 Windows 原生预构建。
    const launcherManifestPath = path.join(launcherRoot, "package.json");
    const launcherManifest = JSON.parse(readFileSync(launcherManifestPath, "utf8"));
    delete launcherManifest.optionalDependencies;
    writeFileSync(launcherManifestPath, `${JSON.stringify(launcherManifest, null, 2)}\n`);
    run("bun", ["install", "--production", "--ignore-scripts", "--os", "win32", "--cpu", "x64"], { cwd: launcherRoot });
    const windowsLauncher = buildWindowsLauncher({ projectRoot, stageRoot, run });
    cpSync(windowsLauncher, path.join(packageRoot, "BoxTeam.exe"));
    cpSync(windowsLauncher, path.join(packageRoot, "BoxTeamDoctor.exe"));
    writeStandaloneLauncherScripts(packageRoot);

    await createZipArchive(packageRoot, standaloneArchive);
    return { standaloneArchive, packageRoot, packageStageRoot };
  } catch (error) {
    rmSync(packageStageRoot, { recursive: true, force: true });
    throw error;
  }
}

function buildWindowsLauncher({ projectRoot, stageRoot, run }) {
  const compiler =
    process.env.BOXTEAM_WINDOWS_CC ??
    "gcc";
  const launcherOutputRoot = path.join(stageRoot, "windows-launcher");
  const launcherOutput = path.join(launcherOutputRoot, "BoxTeam.exe");
  const iconResource = path.join(launcherOutputRoot, "branding.o");
  mkdirSync(launcherOutputRoot, { recursive: true });
  const compilerPath = path.dirname(compiler);
  const compilerEnvironment = { ...process.env };
  if (path.isAbsolute(compiler)) {
    // Windows 环境通常使用 Path；不能再加 PATH，让子进程收到两份不同值。
    const pathKey = Object.keys(compilerEnvironment).find(key => key.toLowerCase() === "path") ?? "PATH";
    compilerEnvironment[pathKey] = `${compilerPath}${path.delimiter}${compilerEnvironment[pathKey] ?? ""}`;
  }
  // 与 GCC 使用同一工具链环境，将多尺寸树叶图标嵌入 EXE 的资源表。
  run("windres", [
    "--include-dir", path.join(projectRoot, "resources", "branding"),
    "--input", path.join(projectRoot, "packaging/runtime/windows/launcher.rc"),
    "--output-format", "coff", "--output", iconResource,
  ], { env: compilerEnvironment });
  run(compiler, [
    "-municode",
    "-mconsole",
    "-O2",
    "-s",
    path.join(projectRoot, "packaging", "runtime", "windows", "launcher.c"),
    iconResource,
    "-o",
    launcherOutput,
    "-lole32", "-loleaut32", "-luuid",
  ], { env: compilerEnvironment });
  if (!existsSync(launcherOutput)) {
    throw new Error(`Windows 原生启动器未生成: ${launcherOutput}`);
  }
  return launcherOutput;
}

function buildWindowsInstaller({ projectRoot, installerRoot, packageRoot, run }) {
  const standaloneDirectoryName = `boxteam-runtime-windows-x64-${BOXTEAM_VERSION}`;
  const installerArchive = path.join(
    installerRoot,
    `${standaloneDirectoryName}-setup.exe`,
  );
  const nsisCommand = process.env.BOXTEAM_NSIS_BIN ?? "makensis";
  const nsisEnvironment = process.env.BOXTEAM_NSIS_ROOT
    ? { ...process.env, NSISDIR: process.env.BOXTEAM_NSIS_ROOT }
    : process.env;
  mkdirSync(installerRoot, { recursive: true });
  run(nsisCommand, [
    `-DVERSION=${BOXTEAM_VERSION}`,
    `-DINPUTDIR=${packageRoot}`,
    `-DOUTPUT=${installerArchive}`,
    path.join(projectRoot, "packaging", "installers", "windows.nsi"),
  ], {
    env: nsisEnvironment,
  });
  if (!existsSync(installerArchive)) {
    throw new Error(`Windows 安装器未生成: ${installerArchive}`);
  }
  return installerArchive;
}
