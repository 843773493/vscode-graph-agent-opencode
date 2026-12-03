import { useEffect, useState } from 'react';
import { t } from '../../../../shared/core/i18n/index.js';
import { watchPluginInventory } from '../../../../web/src/api/pluginInventory.js';
import type { PluginInventoryResultDTO } from '../../../../web/src/types/protocol_generated/boxteam/gateway/v2/service_plugin.js';
import { themeSelectionKeys, type AppearanceSettings, type PluginThemeSelection } from '../../../../web/src/theme/appearance.js';
import { errorSummary } from '../../../../web/src/utils/errorMessage.js';
import { installedThemes } from '../../extensions/packages/pluginInventory.js';
import type { SettingsCategoryOptions } from '../categories.js';

/** 选项来自当前入口安装库存，所选身份仍由原外观配置持有。 */
export function PluginThemeSetting({ gatewayId, plugin, settings, onChange }: {
  gatewayId: string;
  plugin: SettingsCategoryOptions['themePlugin'];
  settings: AppearanceSettings;
  onChange(selection: PluginThemeSelection | null, useThemeBackground: boolean): void;
}) {
  const [inventory, setInventory] = useState<PluginInventoryResultDTO>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    const controller = new AbortController();
    void watchPluginInventory({ gateway_id: gatewayId }, controller.signal, setInventory)
      .catch(cause => { if (!controller.signal.aborted) setError(cause); });
    return () => controller.abort();
  }, [gatewayId]);

  if (error) return <p role="alert">{errorSummary(error)}</p>;
  if (!inventory) return <p role="status">{t('gateway.control.loadingPage')}</p>;
  const themes = installedThemes(inventory, gatewayId).filter(({ selection }) =>
    !plugin || selection.package_id === plugin.packageId && selection.plugin_id === plugin.pluginId);
  if (!themes.length) return plugin ? <p role="status">{t('plugins.noThemeSettings')}</p> : null;

  const current = settings.theme;
  const id = ({ selection }: typeof themes[number]) => JSON.stringify([selection.package_id, selection.plugin_id, selection.theme_id]);
  const selected = themes.find(({ selection }) => current && themeSelectionKeys.every(key => current[key] === selection[key]));
  const otherPlugin = plugin && current && (current.gateway_id !== gatewayId || current.package_id !== plugin.packageId || current.plugin_id !== plugin.pluginId);
  const custom = settings.overrides.background?.image !== undefined;
  const label = t(themes.every(({ theme }) => theme.background) ? 'appearance.selectPluginBackground' : 'appearance.selectPluginTheme');
  return <label className="boxteam-plugin-theme-setting">
    <span>{label}</span>
    <select value={custom ? 'custom' : selected ? id(selected) : current ? 'other' : ''} onChange={event => {
      const choice = themes.find(item => id(item) === event.currentTarget.value);
      onChange(choice?.selection ?? null, Boolean(choice?.theme.background));
    }}>
      <option value="" disabled={Boolean(otherPlugin)}>{t('appearance.disablePluginTheme')}</option>
      {custom && <option value="custom" disabled>{t('appearance.customBackgroundInUse')}</option>}
      {current && !selected && <option value="other" disabled>{t('appearance.otherPluginThemeInUse')}</option>}
      {themes.map(item => <option key={id(item)} value={id(item)}>{item.theme.name}</option>)}
    </select>
  </label>;
}
