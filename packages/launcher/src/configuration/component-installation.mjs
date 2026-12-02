import { lstat, link, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  componentOrigin, manifestObject, readComponentManifest, readSignedObject,
} from "./component-manifest.mjs";
import { extractComponent, fetchComponent, fetchReleaseDocument } from "./component-files.mjs";

const complete = ".boxteam-complete.json";

function optionalFile(file) {
  return readFile(file, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}

export function generationLocation(boxteamHome, release) {
  manifestObject(release.target, release.version, release.manifest_sha256);
  return path.join(boxteamHome, "installations", "generations", release.manifest_sha256);
}

export async function preparedGeneration(boxteamHome, release) {
  const root = generationLocation(boxteamHome, release);
  const bytes = await optionalFile(path.join(root, complete));
  if (bytes === null) return null;
  const expected = JSON.parse(bytes);
  if (expected.digest !== release.manifest_sha256 ||
      expected.target !== release.target || expected.version !== release.version) {
    throw new Error(`运行时代登记与 npm 所选发行不一致: ${root}`);
  }
  return root;
}

async function linkTree(source, destination) {
  const type = await lstat(source);
  if (type.isDirectory()) {
    await mkdir(destination, { recursive: true });
    for (const name of await readdir(source)) {
      await linkTree(path.join(source, name), path.join(destination, name));
    }
  } else if (type.isSymbolicLink()) {
    await symlink(await readlink(source), destination);
  } else {
    await link(source, destination);
  }
}

export async function prepareRuntimeGeneration({ boxteamHome, release, onComponent }) {
  const prepared = await preparedGeneration(boxteamHome, release);
  if (prepared !== null) return prepared;
  const root = generationLocation(boxteamHome, release);
  const installationRoot = path.join(boxteamHome, "installations");
  await mkdir(path.dirname(root), { recursive: true, mode: 0o700 });
  const { Lock, openLock } = await import("@lickle/lock");
  // 下载和回收使用准备锁，运行实例准入仍由 Launcher 的同 Home 入口持有。
  const guard = await openLock(path.join(installationRoot, "prepare.lock"), Lock.Exclusive, { timeout: 20 * 60_000 });
  let temporary;
  try {
    if (await preparedGeneration(boxteamHome, release)) return root;
    const base = componentOrigin(release.base_url);
    const object = manifestObject(release.target, release.version, release.manifest_sha256);
    const { document, digest } = readSignedObject(await fetchReleaseDocument(base, object), release.public_key, release.manifest_sha256);
    const manifest = readComponentManifest(document, release.target, release.version);
    temporary = await mkdtemp(path.join(installationRoot, ".preparing-"));
    const stage = path.join(temporary, "generation");
    await mkdir(stage, { mode: 0o700 });
    const cacheKeys = [];
    for (const component of manifest.components) {
      const cacheKey = `${manifest.target}-${component.id}-${component.layout}-${component.content_sha256}`;
      cacheKeys.push(cacheKey);
      const cache = path.join(installationRoot, "components", cacheKey);
      const record = await optionalFile(path.join(cache, complete));
      let transferred = 0;
      if (record !== cacheKey) {
        if (record !== null) throw new Error(`组件缓存登记损坏: ${cache}`);
        const archive = path.join(temporary, component.archive_sha256 + ".tar.gz");
        transferred = await fetchComponent(base, component, archive);
        const unpack = path.join(temporary, component.id);
        const payload = path.join(unpack, "payload");
        await extractComponent(archive, payload, component, manifest.target);
        await writeFile(path.join(unpack, complete), cacheKey);
        await mkdir(path.dirname(cache), { recursive: true, mode: 0o700 });
        await rename(unpack, cache);
        await rm(archive);
      }
      for (const entry of component.paths) {
        const destination = path.join(stage, entry);
        await mkdir(path.dirname(destination), { recursive: true });
        await linkTree(path.join(cache, "payload", entry), destination);
      }
      onComponent?.({ id: component.id, transferred, reused: record !== null });
    }
    await writeFile(path.join(stage, complete), JSON.stringify({
      digest, version: manifest.version, target: manifest.target, commit: manifest.commit, cacheKeys,
    }));
    await rename(stage, root);
    return root;
  } finally {
    try { if (temporary) await rm(temporary, { force: true, recursive: true }); }
    finally { await guard.drop(); }
  }
}
