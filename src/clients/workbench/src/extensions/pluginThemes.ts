import { t } from '../../../shared/core/i18n/index.js';
import { Action2, MenuId, registerAction2 } from '../../upstream/src/vs/platform/actions/common/actions.js';
import { ConfigurationTarget, IConfigurationService } from '../../upstream/src/vs/platform/configuration/common/configuration.js';
import type { ServicesAccessor } from '../../upstream/src/vs/platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../upstream/src/vs/platform/quickinput/common/quickInput.js';
import { onGatewayTokenInvalidated } from '../../../web/src/api/http.js';
import type { PluginInventoryResultDTO, PluginThemeContribution } from '../../../web/src/types/protocol_generated/boxteam/gateway/v2/service_plugin.js';
import { gateway } from '../agentApi.js';
import { workspaceContext } from '../workspaceContext.js';

import { APPEARANCE_SETTING } from '../../../web/src/theme/theme.js';
import { readAppearanceSettings, themeSelectionKeys, type PluginThemeSelection } from '../../../web/src/theme/appearance.js';

/** 所有主题入口只更新当前 profile 的覆盖层，不写 Gateway 插件绑定。 */
export function selectPluginTheme(configuration: IConfigurationService, selection: PluginThemeSelection | null): Promise<void> {
  if (selection && workspaceContext.getSnapshot().gatewayId !== selection.gateway_id) throw new Error(t('appearance.themeGatewayChanged'));
  return configuration.updateValue(APPEARANCE_SETTING, {
    ...readAppearanceSettings(configuration.getValue(APPEARANCE_SETTING)), theme: selection,
  }, ConfigurationTarget.USER);
}

export function pluginThemeBackgroundUrl(selection: PluginThemeSelection, ornament?: string): string {
  return new URL('/api/gateway/theme-packages/' + themeSelectionKeys.map(key => encodeURIComponent(selection[key])).join('/') + (ornament ? '/ornament/' + encodeURIComponent(ornament) : '/background'), location.href).href;
}

/** 每次应用解析原安装库存，不复制主题正文到 profile 或另建主题目录。 */
export async function resolvePluginTheme(selection: PluginThemeSelection, signal: AbortSignal): Promise<PluginThemeContribution> {
  if (workspaceContext.getSnapshot().gatewayId !== selection.gateway_id) throw new Error(t('appearance.themeGatewayChanged'));
  const inventory = await gateway.request<PluginInventoryResultDTO>('/api/gateway/service-plugins/inventory', {
    method: 'POST', body: JSON.stringify({ gateway_id: selection.gateway_id }), signal,
  });
  signal.throwIfAborted();
  const theme = inventory.packages.find(pkg => pkg.manifest?.package_id === selection.package_id && pkg.manifest.version === selection.package_version)
    ?.manifest?.plugins.find(plugin => plugin.id === selection.plugin_id)?.contributes?.themes.find(theme => theme.id === selection.theme_id);
  if (!theme) throw new Error(t('appearance.themeUnavailable', selection.package_id, selection.package_version, selection.theme_id));
  return theme;
}

registerAction2(class extends Action2 {
  constructor() {
    super({ id: 'boxteam.appearance.selectPluginTheme', title: { value: t('appearance.selectPluginTheme'), original: 'Select Plugin Theme' }, f1: true,
      menu: [{ id: MenuId.MenubarPreferencesMenu, group: '2_configuration', order: 9 }] });
  }
  async run(accessor: ServicesAccessor): Promise<void> {
    const configuration = accessor.get(IConfigurationService), quickInput = accessor.get(IQuickInputService);
    const gatewayId = workspaceContext.getSnapshot().gatewayId;
    if (!gatewayId) throw new Error(t('appearance.themeGatewayChanged'));
    const abort = new AbortController();
    const unsubscribe = workspaceContext.subscribe(() => {
      if (workspaceContext.getSnapshot().gatewayId !== gatewayId) abort.abort(new Error(t('appearance.themeGatewayChanged')));
    });
    const unsubscribeToken = onGatewayTokenInvalidated(0, () => abort.abort(new Error(t('appearance.themeGatewayChanged'))));
    try {
      const inventory = await gateway.request<PluginInventoryResultDTO>('/api/gateway/service-plugins/inventory', {
        method: 'POST', body: JSON.stringify({ gateway_id: gatewayId }), signal: abort.signal,
      });
      const items: { label: string; description?: string; selection: PluginThemeSelection | null }[] = [
        { label: t('appearance.disablePluginTheme'), selection: null },
        ...inventory.packages.flatMap(pkg => pkg.manifest!.plugins.flatMap(plugin => (plugin.contributes?.themes ?? []).map(theme => ({
          label: theme.name, description: `${pkg.manifest!.name} · ${pkg.manifest!.version}`,
          selection: { gateway_id: gatewayId, package_id: pkg.manifest!.package_id, package_version: pkg.manifest!.version,
            plugin_id: plugin.id, theme_id: theme.id },
        })))),
      ];
      abort.signal.throwIfAborted();
      const selected = await quickInput.pick(items, { placeHolder: t('appearance.selectPluginTheme'), matchOnDescription: true });
      abort.signal.throwIfAborted();
      if (selected) await selectPluginTheme(configuration, selected.selection);
    } finally { unsubscribe(); unsubscribeToken(); }
  }
});
