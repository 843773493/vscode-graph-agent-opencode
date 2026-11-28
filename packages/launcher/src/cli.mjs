import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const SUPPORTED_COMMANDS = new Set([
  "start",
  "stop",
  "restart",
  "doctor",
  "config",
  "gateway",
]);

function resolvePackageVersion() {
  const launcherPackageMetadata = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  const packageVersion = launcherPackageMetadata.version?.trim();
  if (packageVersion) return packageVersion;
  const projectRoot = path.resolve(
    process.env.BOXTEAM_PROJECT_ROOT?.trim() || process.cwd(),
  );
  const projectPackagePath = path.join(projectRoot, "package.json");
  if (!existsSync(projectPackagePath)) {
    throw new Error(`无法解析 BoxTeam 版本，根 package.json 不存在: ${projectPackagePath}`);
  }
  const projectPackage = JSON.parse(
    readFileSync(projectPackagePath, "utf8"),
  );
  const version = projectPackage.version?.trim();
  if (!version) {
    throw new Error(`根 package.json 缺少有效 version: ${projectPackagePath}`);
  }
  return version;
}

let cachedPackageVersion = null;

function packageVersion() {
  cachedPackageVersion ??= resolvePackageVersion();
  return cachedPackageVersion;
}

export async function main(args) {
  if (args.includes("--version") || args.includes("-v")) {
    process.stdout.write(`${packageVersion()}\n`);
    return;
  }
  const command = args[0]?.startsWith("-") ? "start" : (args[0] ?? "start");
  if (!SUPPORTED_COMMANDS.has(command)) throw new Error(`未知命令: ${command}`);
  const commandArgs = command === args[0] ? args.slice(1) : args;
  const manifestIndex = commandArgs.indexOf("--runtime-manifest");
  const environment = { ...process.env };
  if (manifestIndex !== -1) {
    const manifestPath = commandArgs[manifestIndex + 1];
    if (!manifestPath || manifestPath.startsWith("-")) {
      throw new Error("--runtime-manifest 必须提供路径");
    }
    environment.BOXTEAM_RUNTIME_MANIFEST = manifestPath;
  }
  const effectiveArgs =
    manifestIndex === -1
      ? commandArgs
      : commandArgs.filter(
          (_, index) => index !== manifestIndex && index !== manifestIndex + 1,
        );
  if (command === "start" || command === "restart") {
    const unknownArgs = effectiveArgs.filter(arg => arg !== "--no-open");
    if (unknownArgs.length) throw new Error(`未知 ${command} 参数: ${unknownArgs.join(", ")}`);
  }
  const { discoverRuntime } = await import("./configuration/runtime-discovery.mjs");
  const runtime = discoverRuntime({ environment });
  const { defaultBoxteamHome, initializeUserConfiguration } = await import(
    "./config-bootstrap.mjs"
  );
  const boxteamHome = path.resolve(
    environment.BOXTEAM_HOME?.trim() ||
    defaultBoxteamHome(runtime.distribution),
  );
  environment.BOXTEAM_HOME = boxteamHome;
  if (command === "doctor") {
    const { buildDoctorReport, printDoctorReport } = await import("./doctor.mjs");
    const invalidDoctorArgs = effectiveArgs.filter((arg) => arg !== "--json");
    if (invalidDoctorArgs.length > 0) {
      throw new Error(`未知 doctor 参数: ${invalidDoctorArgs.join(", ")}`);
    }
    printDoctorReport(buildDoctorReport({ runtime, boxteamHome }), {
      json: effectiveArgs.includes("--json"),
    });
    return;
  }
  if (command === "stop") {
    const { stopLauncher } = await import("./stop.mjs");
    if (effectiveArgs.length > 0) {
      throw new Error(`未知 stop 参数: ${effectiveArgs.join(", ")}`);
    }
    const result = await stopLauncher({ boxteamHome });
    if (result.status === "not-running") {
      process.stdout.write("BoxTeam 未运行\n");
      return;
    }
    process.stdout.write(
      `BoxTeam 已停止: pid=${String(result.pid)} status=${result.status}\n`,
    );
    return;
  }
  if (command === "restart") {
    const { stopLauncher } = await import("./stop.mjs");
    const result = await stopLauncher({ boxteamHome });
    if (result.status !== "not-running") {
      process.stdout.write(
        `BoxTeam 旧实例已停止: pid=${String(result.pid)} status=${result.status}\n`,
      );
    }
  }
  if (command === "gateway") {
    const { issueFederationToken } = await import("./federation-token.mjs");
    if (effectiveArgs[0] !== "issue-federation-token") {
      throw new Error("未知 gateway 子命令；当前支持 issue-federation-token");
    }
    const output = issueFederationToken({
      runtime,
      environment: {
        ...environment,
        BOXTEAM_HOME: boxteamHome,
      },
      args: effectiveArgs.slice(1),
    });
    if (output) {
      process.stdout.write(`${output}\n`);
    }
    return;
  }
  if (command === "config") {
    if (
      effectiveArgs[0] !== "init" ||
      effectiveArgs.slice(1).some((arg) => arg !== "--force")
    ) {
      throw new Error("未知 config 参数；当前支持 init [--force]");
    }
    const { acquireLauncherInstance } = await import("./instance-lock.mjs");
    const instance = await acquireLauncherInstance({ boxteamHome, runtime });
    if (!instance.owned) throw new Error("本地服务正在启动或运行；请停止服务后再执行 config init");
    try {
      const bootstrap = initializeUserConfiguration({
        runtime, environment: { ...environment, BOXTEAM_HOME: boxteamHome },
        args: effectiveArgs.includes("--force") ? ["--force"] : [],
      });
      if (bootstrap.output) process.stdout.write(`${bootstrap.output}\n`);
    } finally { instance.release(); }
    return;
  }
  const { acquireLauncherInstance } = await import("./instance-lock.mjs");
  const lock = await acquireLauncherInstance({ boxteamHome, runtime });
  if (!lock.owned) {
    const { connectLauncher, openGatewayClient } = await import("./gateway/client.mjs");
    process.stdout.write(`正在连接已有本地服务: pid=${lock.value.pid} 来源=${lock.value.distribution}\n`);
    const connection = await connectLauncher({ boxteamHome, instance: lock.value });
    process.stdout.write(`BoxTeam 已连接: ${connection.url}\n`);
    if (!effectiveArgs.includes("--no-open")) {
      await openGatewayClient({ runtime, environment: { ...environment, BOXTEAM_HOME: boxteamHome },
        url: connection.url, logger: { warning: message => process.stderr.write(`${message}\n`) } });
    }
    return;
  }
  let serviceLog = null;
  let gatewayLog = null;
  try {
    const applicationRequire = createRequire(path.join(runtime.applicationRoot, "package.json"));
    const [
      { openServiceLog, resolveServiceLogPath },
      { superviseGateway },
      { loadRuntimeLogContract, createRuntimeLogger, registerRuntimeLogSink },
      { runtimeLoggingControl, verifyRuntimeControlToken },
    ] = await Promise.all([
      import("./logging/service-log.mjs"),
      import("./gateway/supervisor.mjs"),
      import(pathToFileURL(applicationRequire.resolve("@boxteam/plugin-sdk/logging")).href),
      import(pathToFileURL(applicationRequire.resolve("@boxteam/plugin-sdk/control")).href),
    ]);
    const logContract = loadRuntimeLogContract();
    const logEnvironment = { ...environment, BOXTEAM_PROJECT_ROOT: runtime.applicationRoot };
    if (resolveServiceLogPath(boxteamHome, logEnvironment, logContract) === resolveServiceLogPath(boxteamHome, logEnvironment, logContract, "gateway")) {
      throw new Error("Launcher 显式日志路径不能占用 Gateway 日志文件");
    }
    serviceLog = await openServiceLog({ boxteamHome, contract: logContract, environment: logEnvironment });
    registerRuntimeLogSink(serviceLog);
    const launcherLogger = createRuntimeLogger("launcher", "launcher", serviceLog.stderr, logContract);
    if (environment.BOXTEAM_SERVICE_LOG_PATH?.trim()) {
      environment.BOXTEAM_SERVICE_LOG_PATH = serviceLog.path;
    }
    launcherLogger.info(`日志: ${serviceLog.path}`);
    const bootstrap = initializeUserConfiguration({
      runtime,
      environment: {
        ...environment,
        BOXTEAM_HOME: boxteamHome,
      },
    });
    if (bootstrap.output) {
      launcherLogger.info(`配置: ${bootstrap.output}`);
    }
    gatewayLog = await openServiceLog({ boxteamHome, contract: logContract, environment: logEnvironment, role: "gateway" });
    const exitCode = await superviseGateway({
      runtime,
      environment: bootstrap.environment,
      openBrowser: !effectiveArgs.includes("--no-open"),
      launcherInstance: lock.value,
      gatewayStdout: gatewayLog.stdout,
      gatewayStderr: gatewayLog.stderr,
      logger: launcherLogger,
      authorizeStop(payload) {
        const token = readFileSync(path.join(boxteamHome, "state", "gateway", "credentials", "local-token"), "utf8").trim();
        verifyRuntimeControlToken(payload.token, token);
        if (payload.pid !== lock.value.pid || payload.launcher_token !== lock.value.token) {
          throw new Error("停止请求的 Launcher 实例已变化");
        }
      },
      onRuntimeLogging(payload) {
        const token = readFileSync(path.join(boxteamHome, "state", "gateway", "credentials", "local-token"), "utf8").trim();
        return runtimeLoggingControl(payload, { service: "launcher", token, contract: logContract, logger: launcherLogger });
      },
    });
    process.exitCode = exitCode;
  } finally {
    try {
      try {
        await gatewayLog?.close();
      } finally {
        await serviceLog?.close();
      }
    } finally {
      lock.release();
    }
  }
}
