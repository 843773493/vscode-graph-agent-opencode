import { t } from '../../shared/core/i18n/index.js';
import { isDark } from '../upstream/src/vs/platform/theme/common/theme.js';
import { registerColor } from '../upstream/src/vs/platform/theme/common/colorRegistry.js';
import { registerThemingParticipant } from '../upstream/src/vs/platform/theme/common/themeService.js';

import { Disposable, MutableDisposable, toDisposable } from '../upstream/src/vs/base/common/lifecycle.js';
import { Color } from '../upstream/src/vs/base/common/color.js';
import { basename, dirname, joinPath } from '../upstream/src/vs/base/common/resources.js';
import { generateUuid } from '../upstream/src/vs/base/common/uuid.js';
import { IWorkbenchThemeService, type IColorMap } from '../upstream/src/vs/workbench/services/themes/common/workbenchThemeService.js';
import { resolvePluginTheme, pluginThemeBackgroundUrl } from './extensions/pluginThemes.js';
import { watchPluginInventory } from '../../web/src/api/pluginInventory.js';
import type { PluginInventoryResultDTO } from '../../web/src/types/protocol_generated/boxteam/gateway/v2/service_plugin.js';
import { upgradeAppearanceSelection } from '../../web/src/theme/migrations/v1_json_to_v2_json.js';
import { workspaceContext } from './workspaceContext.js';
import { onGatewayTokenInvalidated } from '../../web/src/api/http.js';
import './pluginTheme.css';
import { DEFAULT_APPEARANCE, readAppearanceSettings, mergeAppearanceSurfaces, resolveSurfaceMaterial, surfaceRoles, ornamentRoles, loadComposerOrnament } from '../../web/src/theme/appearance.js';
import { Registry } from '../upstream/src/vs/platform/registry/common/platform.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../upstream/src/vs/platform/configuration/common/configurationRegistry.js';
import { ConfigurationTarget, IConfigurationService } from '../upstream/src/vs/platform/configuration/common/configuration.js';
import { IFileService } from '../upstream/src/vs/platform/files/common/files.js';
import { IUserDataProfilesService } from '../upstream/src/vs/platform/userDataProfile/common/userDataProfile.js';
import { INotificationService } from '../upstream/src/vs/platform/notification/common/notification.js';
import { IWorkbenchLayoutService } from '../upstream/src/vs/workbench/services/layout/browser/layoutService.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../upstream/src/vs/workbench/common/contributions.js';
import { Action2, MenuId, registerAction2 } from '../upstream/src/vs/platform/actions/common/actions.js';
import type { ServicesAccessor } from '../upstream/src/vs/platform/instantiation/common/instantiation.js';
import { ICommandService } from '../upstream/src/vs/platform/commands/common/commands.js';
import { IWorkbenchConfigurationService } from '../upstream/src/vs/workbench/services/configuration/common/configuration.js';
import { IRemoteAgentService } from '../upstream/src/vs/workbench/services/remote/common/remoteAgentService.js';
import { IUserDataProfileService } from '../upstream/src/vs/workbench/services/userDataProfile/common/userDataProfile.js';
import { APPEARANCE_SETTING, DEFAULT_BACKGROUND, readAppearanceBackground, loadAndApplyBackground, applyBackground } from '../../web/src/theme/theme.js';
import { errorMessage } from '../../web/src/utils/errorMessage.js';
import { failureSummary } from '../../shared/core/failurePresentation.js';
import { ILogService } from '../upstream/src/vs/platform/log/common/log.js';
import type { IColorTheme } from '../upstream/src/vs/platform/theme/common/themeService.js';
import type { ITheme } from '@xterm/xterm';
import { ansiColorIdentifiers } from '../upstream/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.js';

/** 与原 XtermTerminal 一样消费当前主题及 ANSI 色，不维护另一份配色。 */
export function getTerminalTheme(theme: IColorTheme): ITheme {
  const color = (id: string) => theme.getColor(id)?.toString();
  const background = color('terminal.background') ?? color('panel.background');
  const foreground = color('terminal.foreground');
  const result: ITheme = {
    background, foreground,
    cursor: color('terminalCursor.foreground') ?? foreground,
    cursorAccent: color('terminalCursor.background') ?? background,
    selectionBackground: color('terminal.selectionBackground'),
    selectionInactiveBackground: color('terminal.inactiveSelectionBackground'),
    selectionForeground: color('terminal.selectionForeground'),
    scrollbarSliderBackground: color('scrollbarSlider.background'),
    scrollbarSliderHoverBackground: color('scrollbarSlider.hoverBackground'),
    scrollbarSliderActiveBackground: color('scrollbarSlider.activeBackground'),
  };
  const ansi = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'] as const;
  ansi.forEach((key, index) => { result[key] = color(ansiColorIdentifiers[index]); });
  return result;
}

// 聊天专属颜色仍由原主题扩展和 workbench.colorCustomizations 提供。
registerColor('boxteam.chat.background', 'editor.background', t('appearance.chatBackground'));
registerColor('boxteam.chat.inputBackground', 'input.background', t('appearance.inputBackground'));
registerColor('boxteam.chat.inputForeground', 'input.foreground', t('appearance.inputForeground'));
registerColor('boxteam.chat.inputPlaceholderForeground', 'input.placeholderForeground', t('appearance.inputPlaceholderForeground'));
registerColor('boxteam.chat.requestBackground', 'chat.requestBackground', t('appearance.requestBackground'));
registerColor('boxteam.chat.requestForeground', 'editor.foreground', t('appearance.requestForeground'));
registerColor('boxteam.chat.textShadow', Color.transparent, t('appearance.textShadow'));

registerThemingParticipant((theme, collector) => {
  collector.addRule(`.monaco-workbench { --boxteam-color-scheme: ${isDark(theme.type) ? 'dark' : 'light'}; }`);
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
  id: 'boxteam.appearance', title: t('appearance.title'),
  properties: {
    [APPEARANCE_SETTING]: {
      type: 'object', scope: ConfigurationScope.MACHINE, default: DEFAULT_APPEARANCE,
      description: t('appearance.pluginThemeDescription'), additionalProperties: false,
      properties: {
        theme: {
          type: ['object', 'null'], default: null, additionalProperties: false,
          required: ['gateway_id', 'package_id', 'plugin_id', 'theme_id'],
          properties: Object.fromEntries(['gateway_id', 'package_id', 'plugin_id', 'theme_id'].map(key => [key, { type: 'string', minLength: 1 }])),
        },
        overrides: {
          type: 'object', default: {}, additionalProperties: false,
          properties: {
            colors: { type: 'object', additionalProperties: { type: 'string', pattern: '^#(?:[a-fA-F0-9]{6}|[a-fA-F0-9]{8})$' } },
            background: {
              type: 'object', additionalProperties: false,
              properties: {
                image: { type: 'string', pattern: '^(https?://.+)?$', description: t('appearance.imageDescription') },
                position: { type: 'string', description: t('appearance.positionDescription') },
                size: { type: 'string', description: t('appearance.sizeDescription') },
                repeat: { type: 'string', enum: ['no-repeat', 'repeat', 'repeat-x', 'repeat-y', 'space', 'round'] },
                overlay: { type: 'string', description: t('appearance.overlayDescription') },
              },
            },
            surfaces: {
              type: 'object', additionalProperties: false,
              properties: Object.fromEntries(surfaceRoles.map(role => [role, {
                type: 'object', additionalProperties: false, properties: {
                  radius: { type: 'integer', minimum: 0, maximum: 32 }, blur: { type: 'integer', minimum: 0, maximum: 24 },
                  border_width: { type: 'integer', minimum: 0, maximum: 4 },
                  border_color: { type: 'string', pattern: '^#(?:[a-fA-F0-9]{6}|[a-fA-F0-9]{8})$' },
                  shadow: { type: 'string', enum: ['none', 'subtle', 'elevated'] },
                  saturation: { type: 'integer', minimum: 0, maximum: 200 },
                  ...(role === 'composer' ? { ornament: {
                    type: 'object', additionalProperties: false,
                    anyOf: [{ maxProperties: 0 }, { required: [...ornamentRoles] }],
                    properties: Object.fromEntries(ornamentRoles.map(key => [key, { type: 'string', pattern: '^https?://.+' }])),
                  } } : {}),
                  ...(role === 'sidebar' ? { fade: { type: 'string', enum: ['none', 'outer-corners'] } } : {}),
                  tint: { type: 'object', additionalProperties: false, properties: Object.fromEntries(['top', 'middle', 'bottom'].map(key => [key, {
                    type: 'string', pattern: '^#(?:[a-fA-F0-9]{6}|[a-fA-F0-9]{8})$',
                  }])) },
                },
              }])),
            },
          },
        },
      },
    },
  },
});

registerAction2(class extends Action2 {
  constructor() {
    super({ id: 'boxteam.appearance.open', title: { value: t('appearance.title'), original: 'BoxTeam Appearance' }, f1: true,
      menu: [
        { id: MenuId.GlobalActivity, group: '2_configuration', order: 8 },
        { id: MenuId.MenubarPreferencesMenu, group: '2_configuration', order: 8 },
      ] });
  }
  run(accessor: ServicesAccessor): Promise<void> {
    return accessor.get(ICommandService).executeCommand('workbench.action.openSettings', '@id:boxteam.appearance');
  }
});

registerAction2(class extends Action2 {
  constructor() {
    super({ id: 'boxteam.appearance.upgradeSelection', title: {
      value: t('appearance.upgradeSelection'), original: 'Upgrade BoxTeam Theme Selection',
    }, f1: true });
  }
  async run(accessor: ServicesAccessor): Promise<void> {
    const configuration = accessor.get(IWorkbenchConfigurationService);
    const notifications = accessor.get(INotificationService);
    const files = accessor.get(IFileService);
    const profiles = accessor.get(IUserDataProfilesService);
    const profileService = accessor.get(IUserDataProfileService);
    const remote = accessor.get(IRemoteAgentService);
    const setting = configuration.inspect(APPEARANCE_SETTING);
    const useRemote = setting.userRemoteValue !== undefined;
    const original = useRemote ? setting.userRemoteValue : setting.userLocalValue;
    const upgraded = upgradeAppearanceSelection(original);
    if (!upgraded) {
      notifications.info(t('appearance.noSelectionUpgrade'));
      return;
    }
    const localSettings = () => (configuration.isSettingAppliedForAllProfiles(APPEARANCE_SETTING)
      ? profiles.defaultProfile : profileService.currentProfile).settingsResource;
    const settingsPath = useRemote ? (await remote.getEnvironment())?.settingsPath : localSettings();
    if (!settingsPath) throw new Error(t('appearance.selectionUpgradeSourceChanged'));
    const before = await files.readFile(settingsPath);
    const backup = joinPath(dirname(settingsPath), `${basename(settingsPath)}.theme-backup-${generateUuid()}`);
    await files.createFile(backup, before.value, { overwrite: false });
    const latest = configuration.inspect(APPEARANCE_SETTING);
    if (before.etag !== (await files.readFile(settingsPath)).etag
        || (!useRemote && localSettings().toString() !== settingsPath.toString())
        || JSON.stringify(useRemote ? latest.userRemoteValue : latest.userLocalValue) !== JSON.stringify(original)) {
      throw new Error(t('appearance.selectionUpgradeSourceChanged'));
    }
    await configuration.updateValue(APPEARANCE_SETTING, upgraded,
      useRemote ? ConfigurationTarget.USER_REMOTE : ConfigurationTarget.USER_LOCAL);
    notifications.info(t('appearance.selectionUpgradeComplete', backup.path));
  }
});

/** 原生 JSON 编辑与设置页共用的配置值校验。 */
export function readWorkbenchBackground(value: unknown) {
  const background = readAppearanceBackground(value);
  // 纯色遮罩与既有渐变共用同一背景链路，插件只声明颜色，不提供选择器。
  if (/^#(?:[a-fA-F0-9]{6}|[a-fA-F0-9]{8})$/.test(background.overlay)) {
    background.overlay = `linear-gradient(${background.overlay}, ${background.overlay})`;
  }
  for (const [key, property] of [['position', 'background-position'], ['size', 'background-size'], ['repeat', 'background-repeat'], ['overlay', 'background-image']] as const) {
    if (!CSS.supports(property, background[key])) throw new Error(t('appearance.invalidCss', APPEARANCE_SETTING, key, background[key]));
  }
  return background;
}

/** 唯一背景监听与预载；新建的 React ShadowRoot 直接继承 Workbench 变量。 */
class AppearanceContribution extends Disposable {
  private load?: AbortController;
  private readonly inventoryWatch = this._register(new MutableDisposable());
  private inventory?: PluginInventoryResultDTO;
  private readonly overlay = this._register(new MutableDisposable());
  private readonly materialLayers = this._register(new MutableDisposable());
  private gatewayId: string | null = null;
  constructor(
    @IConfigurationService private readonly configuration: IConfigurationService,
    @IWorkbenchLayoutService private readonly layout: IWorkbenchLayoutService,
    @INotificationService private readonly notifications: INotificationService,
    @ILogService private readonly log: ILogService,
    @IWorkbenchThemeService private readonly themes: IWorkbenchThemeService,
  ) {
    super();
    this._register(this.configuration.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration(APPEARANCE_SETTING)) this.apply();
    }));
    this._register(toDisposable(workspaceContext.subscribe(() => {
      const gatewayId = workspaceContext.getSnapshot().gatewayId;
      if (this.gatewayId !== gatewayId) {
        this.gatewayId = gatewayId;
        this.inventoryWatch.clear(); this.inventory = undefined;
        this.apply();
      }
    })));
    this._register(toDisposable(onGatewayTokenInvalidated(0, () => {
      this.inventoryWatch.clear(); this.inventory = undefined; this.apply();
    })));
    this.apply();
  }
  private apply(): void {
    this.load?.abort();
    const load = this.load = new AbortController();
    void this.applyCurrent(load.signal).catch(cause => {
      if (load.signal.aborted) return;
      this.clearPluginTheme();
      applyBackground(DEFAULT_BACKGROUND, this.layout.mainContainer);
      this.notifications.error(cause instanceof Error ? cause : errorMessage(cause));
    });
  }
  private observeInventory(gatewayId: string): void {
    if (this.inventoryWatch.value) return;
    const controller = new AbortController();
    this.inventoryWatch.value = toDisposable(() => controller.abort());
    void watchPluginInventory({ gateway_id: gatewayId }, controller.signal, inventory => {
      this.inventory = inventory;
      this.apply();
    }).catch(error => {
      if (controller.signal.aborted) return;
      this.inventory = undefined;
      this.notifications.error(error instanceof Error ? error : errorMessage(error));
      this.apply();
    });
  }
  private clearPluginTheme(): void {
    this.materialLayers.clear();
    this.overlay.clear();
    this.layout.mainContainer.classList.remove('boxteam-plugin-theme');
    for (const name of Array.from(this.layout.mainContainer.classList)) {
      if (name.startsWith('boxteam-theme-')) this.layout.mainContainer.classList.remove(name);
    }
    for (const property of Array.from(this.layout.mainContainer.style)) {
      if (property.startsWith('--boxteam-theme-')) this.layout.mainContainer.style.removeProperty(property);
    }
    this.layout.mainContainer.style.removeProperty('--bt-surface-background-images');
  }
  private async applyCurrent(signal: AbortSignal): Promise<void> {
    const settings = readAppearanceSettings(this.configuration.getValue(APPEARANCE_SETTING));
    let background = DEFAULT_BACKGROUND;
    const selection = settings.theme;
    const gatewayId = workspaceContext.getSnapshot().gatewayId;
    let resolved: ReturnType<typeof resolvePluginTheme> | null = null;
    if (selection && selection.gateway_id === gatewayId) {
      this.observeInventory(selection.gateway_id);
      if (this.inventory) {
        try { resolved = resolvePluginTheme(selection, this.inventory); }
        catch (error) { this.notifications.error(error instanceof Error ? error : errorMessage(error)); }
      }
    } else {
      this.inventoryWatch.clear(); this.inventory = undefined;
      if (selection && gatewayId) this.notifications.error(t('appearance.themeGatewayChanged'));
    }
    // 等待身份或库存时也撤销旧主题，用户覆盖始终沿同一外观链路应用。
    let theme = resolved?.theme ?? null;
    if (theme?.background && resolved) background = { ...background, image: pluginThemeBackgroundUrl(resolved.selection, resolved.version),
      position: theme.background.position ?? background.position, size: theme.background.size ?? background.size,
      overlay: theme.background.overlay ?? background.overlay };
    background = readWorkbenchBackground({ ...background, ...settings.overrides.background });
    const result = await loadAndApplyBackground(background, { root: this.layout.mainContainer, signal });
    signal.throwIfAborted();
    const themeSurfaces = { ...theme?.surfaces };
    if (resolved && themeSurfaces.composer?.ornament) {
      themeSurfaces.composer = { ...themeSurfaces.composer,
        ornament: Object.fromEntries(Object.keys(themeSurfaces.composer.ornament).map(role => [role, pluginThemeBackgroundUrl(resolved.selection, resolved.version, role)])) };
    }
    const surfaces = mergeAppearanceSurfaces(result.backgroundWarning ? {} : themeSurfaces, settings.overrides.surfaces);
    const ornament = await loadComposerOrnament(surfaces.composer?.ornament ?? {}, signal);
    signal.throwIfAborted();
    this.clearPluginTheme();
    if (result.backgroundWarning) {
      this.log.warn(errorMessage(result.backgroundWarning)); this.notifications.warn(failureSummary(result.backgroundWarning));
      // 背景失败撤销主题层，仍按同一链路保留用户外观覆盖。
      theme = null;
    }
    if (theme || Object.keys(settings.overrides).length) {
      const colors: IColorMap = {};
      for (const [id, value] of Object.entries({ ...theme?.colors, ...settings.overrides.colors })) colors[id] = Color.fromHex(value);
      this.overlay.value = this.themes.registerColorThemeOverlay(() => colors);
      for (const [role, surface] of Object.entries(surfaces)) {
        for (const [key, css] of Object.entries(resolveSurfaceMaterial(surface ?? {}))) {
          this.layout.mainContainer.style.setProperty(`--boxteam-theme-${role}-${key.replaceAll('_', '-')}`, css);
          this.layout.mainContainer.classList.add(`boxteam-theme-${role}-${key}`);
        }
      }
      if (Object.keys(ornament).length) this.layout.mainContainer.classList.add('boxteam-theme-composer-ornament');
      for (const [key, value] of Object.entries(ornament)) {
        this.layout.mainContainer.style.setProperty(`--boxteam-theme-composer-ornament-${key}`, value);
      }
      this.layout.mainContainer.style.setProperty('--bt-surface-background-images', 'none');
      this.layout.mainContainer.classList.add('boxteam-plugin-theme');
      if (background.image && !result.backgroundWarning) this.layout.mainContainer.classList.add('boxteam-theme-background');
      if (this.layout.mainContainer.classList.contains('boxteam-theme-sidebar-mask')) {
        const layers = ['primary', 'auxiliary'].map(region => {
          const layer = this.layout.mainContainer.ownerDocument.createElement('div');
          layer.className = `boxteam-theme-corner-material ${region}`;
          layer.setAttribute('aria-hidden', 'true');
          this.layout.mainContainer.append(layer);
          return layer;
        });
        this.materialLayers.value = toDisposable(() => layers.forEach(layer => layer.remove()));
      }
    }
  }
  override dispose(): void { this.load?.abort(); this.clearPluginTheme(); super.dispose(); }
}
registerWorkbenchContribution2('boxteam.appearance', AppearanceContribution, WorkbenchPhase.BlockRestore);
