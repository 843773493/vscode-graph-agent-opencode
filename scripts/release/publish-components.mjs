import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { publishComponentRelease } from "../../packaging/runtime/component-release.mjs";
import { packComponentNpmPackage, stageComponentNpmPackage } from "../../packaging/runtime/component-npm.mjs";
import { assertReleaseSource } from "./source-policy.mjs";

const { values } = parseArgs({ options: {
  "project-root": { type: "string" },
  "component-output": { type: "string" },
  "destination": { type: "string" },
  "signing-key": { type: "string" },
  "npm-component-url": { type: "string" },
  "channel": { type: "string" },
  "sequence": { type: "string" },
  "expires-at": { type: "string" },
  "from": { type: "string", multiple: true },
  "development": { type: "boolean" },
} });
for (const option of ["component-output", "destination", "signing-key"]) {
  if (!values[option]) throw new Error(`必须显式提供 --${option}`);
}
const root = path.resolve(values["project-root"] ?? process.cwd());
const source = path.resolve(values["component-output"]);
const destination = path.resolve(values.destination);
const release = assertReleaseSource(root, { development: values.development === true });
const manifest = JSON.parse(await readFile(path.join(source, "manifest.unsigned.json"), "utf8"));
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
if (manifest.commit !== release.commit || manifest.version !== version) {
  throw new Error(`组件构建来源与选定发行候选不一致: ${manifest.commit}@${manifest.version}`);
}
if (!values.channel && (values.sequence || values["expires-at"] || values.from)) {
  throw new Error("发布序号、有效期及允许来源需要显式指定 --channel");
}
const signed = await publishComponentRelease({
  source, destination,
  privateKey: await readFile(path.resolve(values["signing-key"])),
  channel: values.channel && {
    name: values.channel,
    sequence: Number(values.sequence),
    expiresAt: values["expires-at"],
    sources: values.from ?? [],
  },
});
let platformTarball;
if (values["npm-component-url"]) {
  const packageRoot = await stageComponentNpmPackage({
    projectRoot: root, directory: path.join(source, "npm-stage"), signed, baseUrl: values["npm-component-url"],
  });
  platformTarball = await packComponentNpmPackage(packageRoot, path.join(source, "npm-tarballs"));
}
console.log(JSON.stringify({ commit: release.commit, version, destination, manifest: signed.object,
  sha256: signed.digest, platform_tarball: platformTarball }));
