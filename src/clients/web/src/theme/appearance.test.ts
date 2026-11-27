import { describe, expect, test } from 'bun:test';
import { mergeAppearanceSurfaces, readAppearanceSettings } from './appearance';

const selection = { gateway_id: 'gateway', package_id: 'theme', package_version: '1.0.0', plugin_id: 'lake', theme_id: 'lake' };
describe('单一外观设置', () => {
  test('局部用户覆盖保留主题其它属性，零值可明确关闭效果', () => {
    const appearance = readAppearanceSettings({ theme: selection, overrides: { surfaces: { composer: { radius: 0, blur: 0 } } } });
    expect(mergeAppearanceSurfaces({ composer: { radius: 16, blur: 12, border_width: 1 } }, appearance.overrides.surfaces).composer)
      .toEqual({ radius: 0, blur: 0, border_width: 1 });
    expect(appearance.theme).toEqual(selection);
  });
  test('用户背景只保存填写字段，不将产品默认值变成覆盖', () => {
    const appearance = readAppearanceSettings({ overrides: { background: { image: 'https://example.com/lake.webp' } } });
    expect(appearance.overrides.background).toEqual({ image: 'https://example.com/lake.webp' });
  });
  test.each([
    { css: 'body { display: none }' },
    { surfaces: { unknown: { radius: 8 } } },
    { surfaces: { composer: { blur: 25 } } },
    { surfaces: { composer: { radius: -1 } } },
    { surfaces: { dialog: { shadow: 'url(https://example.com)' } } },
    { colors: { 'editor.background': 'url(https://example.com)' } },
  ])('拒绝未开放字段和可执行样式 %j', overrides => {
    expect(() => readAppearanceSettings({ overrides })).toThrow();
  });
});
