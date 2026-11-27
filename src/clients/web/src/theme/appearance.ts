import type { PluginThemeSurface } from '../types/protocol_generated/boxteam/gateway/v2/service_plugin';
import { t } from '../../../shared/core/i18n/index.js';
import { APPEARANCE_SETTING, readAppearanceBackground, type AppearanceBackground } from './theme';

export interface PluginThemeSelection {
  gateway_id: string;
  package_id: string;
  package_version: string;
  plugin_id: string;
  theme_id: string;
}
export const themeSelectionKeys = ['gateway_id', 'package_id', 'package_version', 'plugin_id', 'theme_id'] as const;
export const surfaceRoles = ['dialog', 'chatBubble', 'composer', 'sidebar', 'chrome'] as const;
export type SurfaceRole = typeof surfaceRoles[number];
export type AppearanceSurfaces = Partial<Record<SurfaceRole, PluginThemeSurface>>;
export interface AppearanceOverrides {
  colors?: Record<string, string>;
  background?: Partial<AppearanceBackground>;
  surfaces?: AppearanceSurfaces;
}
export interface AppearanceSettings { theme: PluginThemeSelection | null; overrides: AppearanceOverrides }
export const DEFAULT_APPEARANCE: AppearanceSettings = { theme: null, overrides: {} };

/** 配置边界检查；宿主只接收具名角色和参数，不将用户对象当成 CSS 执行。 */
function object(value: unknown, path: string, allowed?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path}: 需要对象`);
  const fields = value as Record<string, unknown>;
  if (allowed && Object.keys(fields).some(key => !allowed.includes(key))) throw new Error(`${path}: 含未知字段`);
  return fields;
}
const hexColor = /^#(?:[a-fA-F0-9]{6}|[a-fA-F0-9]{8})$/;
const numericLimits: Record<string, number | undefined> = { radius: 32, blur: 24, border_width: 4 };
export function readAppearanceSettings(value: unknown): AppearanceSettings {
  const fields = object(value ?? DEFAULT_APPEARANCE, APPEARANCE_SETTING, ['theme', 'overrides']);
  let theme: PluginThemeSelection | null = null;
  if (fields.theme !== null && fields.theme !== undefined) {
    const selection = object(fields.theme, `${APPEARANCE_SETTING}.theme`, themeSelectionKeys);
    if (themeSelectionKeys.some(key => typeof selection[key] !== 'string' || !selection[key])) throw new Error(t('appearance.invalidPluginTheme'));
    theme = selection as unknown as PluginThemeSelection;
  }
  const overrides = object(fields.overrides ?? {}, `${APPEARANCE_SETTING}.overrides`, ['colors', 'background', 'surfaces']);
  if (overrides.colors !== undefined) {
    for (const [id, color] of Object.entries(object(overrides.colors, 'overrides.colors'))) {
      if (!/^[A-Za-z][A-Za-z0-9.]*$/.test(id) || typeof color !== 'string' || !hexColor.test(color)) throw new Error(`颜色 ${id} 必须为十六进制色值`);
    }
  }
  if (overrides.background !== undefined) readAppearanceBackground(overrides.background);
  if (overrides.surfaces !== undefined) {
    for (const [role, raw] of Object.entries(object(overrides.surfaces, 'overrides.surfaces', surfaceRoles))) {
      for (const [key, field] of Object.entries(object(raw, `surfaces.${role}`, ['radius', 'blur', 'border_width', 'border_color', 'shadow']))) {
        const limit = numericLimits[key];
        const valid = limit !== undefined ? typeof field === 'number' && Number.isInteger(field) && field >= 0 && field <= limit
          : key === 'border_color' ? typeof field === 'string' && hexColor.test(field)
            : typeof field === 'string' && ['none', 'subtle', 'elevated'].includes(field);
        if (!valid) throw new Error(`surfaces.${role}.${key}: 无效的表面参数`);
      }
    }
  }
  return { theme, overrides: overrides as AppearanceOverrides };
}

/** 三层逐字段合并；空角色不抹掉主题其它参数，用户可用 0 或 none 明确撤销。 */
export function mergeAppearanceSurfaces(theme: AppearanceSurfaces = {}, overrides: AppearanceSurfaces = {}): AppearanceSurfaces {
  return Object.fromEntries(surfaceRoles.map(role => [role, { ...theme[role], ...overrides[role] }]));
}
