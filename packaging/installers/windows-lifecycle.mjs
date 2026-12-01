import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// 安装器只协调程序替换，实例身份和停止仍由原 Launcher owner 判断。
export async function prepareWindowsInstallation({ installationRoot, environment = process.env,
  loadOwner = async root => ({
    ...await import(pathToFileURL(path.join(root, 'launcher/src/instance-lock.mjs')).href),
    ...await import(pathToFileURL(path.join(root, 'launcher/src/stop.mjs')).href),
  }),
}) {
  const root = path.resolve(installationRoot);
  const boxteamHome = path.resolve(environment.BOXTEAM_HOME?.trim() || path.join(homedir(), '.boxteams'));
  for (const entry of ['runtime', 'launcher']) {
    const relative = path.relative(path.join(root, entry), boxteamHome);
    if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
      throw new Error(`BOXTEAM_HOME 位于待替换程序目录内，停止安装以保留用户数据：${boxteamHome}`);
    }
  }
  const owner = await loadOwner(root);
  const lock = owner.readLauncherLock(boxteamHome);
  if (lock === null) return;
  const manifest = path.join(root, 'runtime/runtime-manifest.json');
  if (path.relative(manifest, path.resolve(lock.value.manifest_path)) !== '') {
    if (owner.processIsAlive(lock.value.pid)) {
      throw new Error(`同一 Home 的后台属于其它安装，未停止：${lock.value.manifest_path}。请先关闭该实例再安装。`);
    }
    return;
  }
  await access(manifest);
  await owner.stopLauncher({ boxteamHome, expectedToken: lock.value.token });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('用法：windows-lifecycle.mjs <已安装程序目录>');
  await prepareWindowsInstallation({ installationRoot: process.argv[2] });
}
