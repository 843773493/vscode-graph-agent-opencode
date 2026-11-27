import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ALPINE_LAKE_FILES, buildAlpineLakeDirectory } from './pack-alpine-lake.mjs';

test('开发主题包含声明、背景与五组装饰，内容变化产生新的不可变版本', () => {
  const root = path.resolve('out/tests/scripts/plugins/pack-alpine-lake/workspace', randomUUID());
  const source = path.join(root, 'resources/plugins/alpine-lake');
  mkdirSync(path.dirname(source), { recursive: true });
  cpSync(path.resolve('resources/plugins/alpine-lake'), source, { recursive: true });
  const original = JSON.parse(readFileSync(path.join(source, 'plugin.jsonc'), 'utf8'));
  const directories = ['first', 'same', 'changed'].map(name => path.join(root, name));
  for (const output of directories.slice(0, 2)) buildAlpineLakeDirectory({ projectRoot: root, output, development: true });
  const manifest = directory => JSON.parse(readFileSync(path.join(directory, 'plugin.jsonc'), 'utf8'));
  expect(readdirSync(directories[0]).sort()).toEqual([...ALPINE_LAKE_FILES].sort());
  const first = manifest(directories[0]);
  expect(first.version).toStartWith(`${original.version}-dev.`);
  expect(manifest(directories[1])).toEqual(first);
  expect({ ...first, version: original.version }).toEqual(original);
  expect(readFileSync(path.join(directories[0], 'alpine-lake.webp'))).toEqual(readFileSync(path.join(source, 'alpine-lake.webp')));
  writeFileSync(path.join(source, 'plugin.jsonc'), JSON.stringify({ ...original, name: '修改后的主题' }));
  buildAlpineLakeDirectory({ projectRoot: root, output: directories[2], development: true });
  expect(manifest(directories[2]).version).not.toBe(first.version);
  expect(() => buildAlpineLakeDirectory({ projectRoot: root, output: directories[0], development: true })).toThrow();
  expect(manifest(directories[0])).toEqual(first);
});
