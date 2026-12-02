import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { ALPINE_LAKE_FILES, buildAlpineLakeDirectory } from './pack-alpine-lake.mjs';

test('开发和发行共用背景变体，素材变化产生新的不可变开发版本', () => {
  const root = path.resolve('out/tests/scripts/plugins/pack-alpine-lake/workspace', randomUUID());
  const source = path.join(root, 'resources/plugins/alpine-lake');
  mkdirSync(path.dirname(source), { recursive: true });
  cpSync(path.resolve('resources/plugins/alpine-lake'), source, { recursive: true });
  const original = JSON.parse(readFileSync(path.join(source, 'plugin.jsonc'), 'utf8'));
  const directories = ['first', 'same', 'changed', 'release'].map(name => path.join(root, name));
  for (const output of directories.slice(0, 2)) buildAlpineLakeDirectory({ projectRoot: root, output, development: true });
  const manifest = directory => JSON.parse(readFileSync(path.join(directory, 'plugin.jsonc'), 'utf8'));
  expect(readdirSync(directories[0]).sort()).toEqual([...ALPINE_LAKE_FILES].sort());
  const first = manifest(directories[0]);
  expect(first.version).toStartWith(`${original.version}-dev.`);
  expect(manifest(directories[1])).toEqual(first);
  buildAlpineLakeDirectory({ projectRoot: root, output: directories[3] });
  expect({ ...first, version: original.version }).toEqual(manifest(directories[3]));
  const [lake, valley] = first.plugins[0].contributes.themes;
  expect(lake).toEqual(original.plugins[0].contributes.themes[0]);
  expect(valley).toEqual({
    ...lake, id: 'snowy-valley', name: '雪峰溪谷 · Snowy Valley',
    background: { ...lake.background, image: 'snowy-valley.webp', position: 'center' },
  });
  expect(readFileSync(path.join(directories[0], 'alpine-lake.webp'))).toEqual(readFileSync(path.join(source, 'alpine-lake.webp')));
  expect(readFileSync(path.join(directories[0], 'snowy-valley.webp'))).toEqual(readFileSync(path.join(source, 'snowy-valley.webp')));
  cpSync(path.join(source, 'alpine-lake.webp'), path.join(source, 'snowy-valley.webp'));
  buildAlpineLakeDirectory({ projectRoot: root, output: directories[2], development: true });
  expect(manifest(directories[2]).version).not.toBe(first.version);
  expect(() => buildAlpineLakeDirectory({ projectRoot: root, output: directories[0], development: true })).toThrow();
  expect(manifest(directories[0])).toEqual(first);
});
