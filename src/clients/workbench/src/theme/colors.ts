import { t } from '../../../shared/core/i18n/index.js';
import { isDark, isHighContrast } from '../../upstream/src/vs/platform/theme/common/theme.js';
import { registerColor, transparent } from '../../upstream/src/vs/platform/theme/common/colorRegistry.js';
import { registerThemingParticipant } from '../../upstream/src/vs/platform/theme/common/themeService.js';
import { Color } from '../../upstream/src/vs/base/common/color.js';
import { ColorThemeData } from '../../upstream/src/vs/workbench/services/themes/common/colorThemeData.js';
import type { IColorTheme } from '../../upstream/src/vs/platform/theme/common/themeService.js';
import type { IColorMap } from '../../upstream/src/vs/workbench/services/themes/common/workbenchThemeService.js';

// 产品表面从宿主角色继承，也可独立于 Monaco 和原生 Webview 覆盖。
registerColor('boxteam.surface.background', 'editor.background', t('appearance.surfaceBackground'));
registerColor('boxteam.surface.foreground', 'editor.foreground', t('appearance.surfaceForeground'));
registerColor('boxteam.codeBackground', 'textCodeBlock.background', t('appearance.codeBackground'));
registerColor('boxteam.linkForeground', 'textLink.foreground', t('appearance.linkForeground'));
registerColor('boxteam.chat.background', 'editor.background', t('appearance.chatBackground'));
registerColor('boxteam.chat.inputBackground', 'input.background', t('appearance.inputBackground'));
registerColor('boxteam.chat.inputForeground', 'input.foreground', t('appearance.inputForeground'));
registerColor('boxteam.chat.inputPlaceholderForeground', 'input.placeholderForeground', t('appearance.inputPlaceholderForeground'));
const formPlaceholderForeground = registerColor('boxteam.input.placeholderForeground', transparent('input.foreground', 0.82), t('appearance.formPlaceholderForeground'));
registerColor('boxteam.chat.requestBackground', 'chat.requestBackground', t('appearance.requestBackground'));
registerColor('boxteam.chat.requestForeground', 'editor.foreground', t('appearance.requestForeground'));
registerColor('boxteam.chat.textShadow', Color.transparent, t('appearance.textShadow'));

registerThemingParticipant((theme, collector) => {
  collector.addRule(`.monaco-workbench { --bt-color-scheme: ${isDark(theme.type) ? 'dark' : 'light'}; }`);
});

export function resolveColorOverlay(base: IColorTheme, colors: IColorMap): IColorMap {
  if (isHighContrast(base.type)) return {};
  const customColor = (id: string) => base instanceof ColorThemeData ? base.getColorCustomization(id) : undefined;
  const effective = { ...colors };
  if (!effective[formPlaceholderForeground] && !customColor(formPlaceholderForeground)) {
    const placeholder = colors['input.placeholderForeground'] ?? customColor('input.placeholderForeground');
    if (placeholder) effective[formPlaceholderForeground] = placeholder;
  }
  // 沿宿主的默认色关系补齐覆盖，保留用户为局部角色明确指定的颜色。
  for (const [key, source] of [
    ['editorHoverWidget.background', 'editorWidget.background'],
    ['editorHoverWidget.foreground', 'editorWidget.foreground'],
    ['settings.dropdownBackground', 'dropdown.background'],
    ['settings.dropdownForeground', 'dropdown.foreground'],
    ['settings.dropdownBorder', 'dropdown.border'],
    ['list.hoverForeground', 'foreground'],
    ['menu.selectionForeground', 'list.activeSelectionForeground'],
    ['settings.headerForeground', 'editorWidget.foreground'],
    ['settings.settingsHeaderHoverForeground', 'settings.headerForeground'],
  ]) {
    if (effective[source] && !customColor(key)) effective[key] ??= effective[source];
  }
  return effective;
}
