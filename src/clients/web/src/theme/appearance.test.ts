import { describe, expect, test } from 'bun:test';
import { mergeAppearanceSurfaces, readAppearanceSettings, resolveSurfaceMaterial } from './appearance';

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
  test('角落遮罩只作用于材质，用户可明确关闭', () => {
    const masked = resolveSurfaceMaterial({ fade: 'outer-corners' });
    expect(masked.mask).toContain('luminance');
    expect(masked.mask).toContain(encodeURIComponent('x1="0" y1="0" x2="1" y2="1"'));
    expect(masked.mask_right).toContain(encodeURIComponent('x1="1" y1="0" x2="0" y2="1"'));
    const merged = mergeAppearanceSurfaces({ sidebar: { blur: 3, fade: 'outer-corners' } }, { sidebar: { fade: 'none' } });
    expect(resolveSurfaceMaterial(merged.sidebar!)).toEqual({ filter: 'blur(3px)' });
  });
  test('用户按色点覆盖渐变，合成同时保留主题模糊与饱和度', () => {
    const settings = readAppearanceSettings({ overrides: { surfaces: { sidebar: { tint: { middle: '#00000000' }, saturation: 0 } } } });
    const surface = mergeAppearanceSurfaces({ sidebar: { blur: 3, saturation: 110, tint: { top: '#08252d66', middle: '#08252d20', bottom: '#08252d80' } } }, settings.overrides.surfaces).sidebar!;
    expect(resolveSurfaceMaterial(surface)).toEqual({
      filter: 'blur(3px) saturate(0%)',
      tint: 'linear-gradient(180deg, #08252d66 0%, #00000000 50%, #08252d80 100%)',
    });
    expect(resolveSurfaceMaterial({})).toEqual({});
    expect(resolveSurfaceMaterial({ tint: { top: '#08252d66' } }).tint)
      .toBe('linear-gradient(180deg, #08252d66 0%, #00000000 50%, #00000000 100%)');
  });
  test.each([
    { css: 'body { display: none }' },
    { surfaces: { unknown: { radius: 8 } } },
    { surfaces: { composer: { blur: 25 } } },
    { surfaces: { composer: { radius: -1 } } },
    { surfaces: { dialog: { shadow: 'url(https://example.com)' } } },
    { surfaces: { sidebar: { tint: { top: 'url(https://example.com)' } } } },
    { surfaces: { sidebar: { tint: { angle: 45 } } } },
    { surfaces: { sidebar: { saturation: 201 } } },
    { surfaces: { sidebar: { fade: 'diagonal' } } },
    { surfaces: { sidebar: { fade: ['none'] } } },
    { surfaces: { composer: { fade: 'outer-corners' } } },
    { colors: { 'editor.background': 'url(https://example.com)' } },
  ])('拒绝未开放字段和可执行样式 %j', overrides => {
    expect(() => readAppearanceSettings({ overrides })).toThrow();
  });
});
