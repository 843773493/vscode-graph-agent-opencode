import { t } from '../../shared/core/i18n/index.js';
import { isDark, isHighContrast } from '../upstream/src/vs/platform/theme/common/theme.js';
import { registerColor } from '../upstream/src/vs/platform/theme/common/colorRegistry.js';
import { registerThemingParticipant } from '../upstream/src/vs/platform/theme/common/themeService.js';

import { Disposable, MutableDisposable, toDisposable } from '../upstream/src/vs/base/common/lifecycle.js';
import { Color } from '../upstream/src/vs/base/common/color.js';
import { basename, dirname, joinPath } from '../upstream/src/vs/base/common/resources.js';
import { generateUuid } from '../upstream/src/vs/base/common/uuid.js';
import { IWorkbenchThemeService, type IColorMap } from '../upstream/src/vs/workbench/services/themes/common/workbenchThemeService.js';
import { resolvePluginTheme, pluginThemeAssetUrl } from './extensions/pluginThemes.js';
import { watchPluginInventory } from '../../web/src/api/pluginInventory.js';
import type { PluginInventoryResultDTO } from '../../web/src/types/protocol_generated/boxteam/gateway/v2/service_plugin.js';
import { upgradeAppearanceSelection } from '../../web/src/theme/migrations/v1_json_to_v2_json.js';
import { workspaceContext } from './workspaceContext.js';
import { onGatewayTokenInvalidated } from '../../web/src/api/http.js';
import './pluginTheme.css';
import './productTheme.css';
import { DEFAULT_APPEARANCE, readAppearanceSettings, mergeAppearanceSurfaces, resolveSurfaceMaterial, surfaceRoles, ornamentRoles, type AppearanceSettings } from '../../web/src/theme/appearance.js';
import { assetIdPattern, buttonSlots, mergeButtonTextures, onAppearanceAssetChanged } from '../../web/src/theme/buttonTextures.js';
import { createAppearanceAssetReader, prepareAppearanceAssets, type AppearanceAssetInputs, type PreparedAppearanceAssets, type PreparedAppearanceImages } from '../../web/src/theme/appearanceAssets.js';
import type { IJSONSchema } from '../upstream/src/vs/base/common/jsonSchema.js';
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
import { IPreferencesService, type IOpenSettingsOptions } from '../upstream/src/vs/workbench/services/preferences/common/preferences.js';
import { IWorkbenchConfigurationService } from '../upstream/src/vs/workbench/services/configuration/common/configuration.js';
import { IRemoteAgentService } from '../upstream/src/vs/workbench/services/remote/common/remoteAgentService.js';
import { IUserDataProfileService } from '../upstream/src/vs/workbench/services/userDataProfile/common/userDataProfile.js';
import { APPEARANCE_SETTING, DEFAULT_BACKGROUND, readAppearanceBackground, applyBackground } from '../../web/src/theme/theme.js';
import { errorMessage } from '../../web/src/utils/errorMessage.js';
import { failureSummary } from '../../shared/core/failurePresentation.js';
import { ILogService } from '../upstream/src/vs/platform/log/common/log.js';
import type { IColorTheme } from '../upstream/src/vs/platform/theme/common/themeService.js';
import type { ITheme } from '@xterm/xterm';
import type { SettingsCategoryOptions } from './settings/categories.js';
import { ansiColorIdentifiers } from '../upstream/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.js';
import { publishResourceAppearance } from '../../web/src/hooks/workspace/useResourceAppearance.js';

/** 与原 XtermTerminal 一样消费当前主题及 ANSI 色，不维护另一份配色。 */
export function getTerminalTheme(theme: IColorTheme): ITheme {
  const color = (id: string) => theme.getColor(id)?.toString();
  const panelBackground = theme.getColor('panel.background');
  const terminalBackground = theme.getColor('terminal.background');
  const foreground = color('terminal.foreground');
  const result: ITheme = {
    // 默认底色由面板绘制；保留它的 RGB 作为 xterm 的文字对比计算基准。
    background: (terminalBackground ?? panelBackground?.transparent(0) ?? Color.transparent).toString(),
    foreground,
    cursor: color('terminalCursor.foreground') ?? foreground,
    cursorAccent: color('terminalCursor.background') ?? (terminalBackground ?? panelBackground)?.toString(),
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

// 产品表面从宿主角色继承，也可独立于 Monaco 和原生 Webview 覆盖。
registerColor('boxteam.surface.background', 'editor.background', t('appearance.surfaceBackground'));
registerColor('boxteam.surface.foreground', 'editor.foreground', t('appearance.surfaceForeground'));
registerColor('boxteam.codeBackground', 'textCodeBlock.background', t('appearance.codeBackground'));
registerColor('boxteam.linkForeground', 'textLink.foreground', t('appearance.linkForeground'));
registerColor('boxteam.chat.background', 'editor.background', t('appearance.chatBackground'));
registerColor('boxteam.chat.inputBackground', 'input.background', t('appearance.inputBackground'));
registerColor('boxteam.chat.inputForeground', 'input.foreground', t('appearance.inputForeground'));
registerColor('boxteam.chat.inputPlaceholderForeground', 'input.placeholderForeground', t('appearance.inputPlaceholderForeground'));
registerColor('boxteam.chat.requestBackground', 'chat.requestBackground', t('appearance.requestBackground'));
registerColor('boxteam.chat.requestForeground', 'editor.foreground', t('appearance.requestForeground'));
registerColor('boxteam.chat.textShadow', Color.transparent, t('appearance.textShadow'));

registerThemingParticipant((theme, collector) => {
  collector.addRule(`.monaco-workbench { --bt-color-scheme: ${isDark(theme.type) ? 'dark' : 'light'}; }`);
});

const buttonStyleSchema: IJSONSchema = {
  type: 'object', additionalProperties: false,
  properties: { border_texture: { oneOf: [
    { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode: { enum: ['none'] } } },
    { type: 'object', additionalProperties: false, required: ['mode', 'gateway_id', 'asset_id', 'slice'],
      properties: { mode: { enum: ['image'] }, gateway_id: { type: 'string', minLength: 1 },
        asset_id: { type: 'string', pattern: assetIdPattern }, slice: { type: 'integer', minimum: 1 } } },
  ] } },
};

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
            controls: { type: 'object', additionalProperties: false, properties: {
              button: { type: 'object', additionalProperties: false, properties: {
                default: buttonStyleSchema,
                slots: { type: 'object', additionalProperties: false,
                  properties: Object.fromEntries(buttonSlots.map(slot => [slot, buttonStyleSchema])) },
              } },
            } },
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
  async run(accessor: ServicesAccessor): Promise<void> {
    const options: IOpenSettingsOptions & SettingsCategoryOptions = {
      settingsCategory: 'client', query: `@id:${APPEARANCE_SETTING}`,
    };
    await accessor.get(IPreferencesService).openSettings(options);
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

type ResolvedTheme = ReturnType<typeof resolvePluginTheme>;
interface AppearanceProjection {
  active: boolean;
  background: ReturnType<typeof readWorkbenchBackground>;
  colors: IColorMap;
  styles: Map<string, string>;
  classes: Set<string>;
}

/** 联合准备图片和控件材质，向本工作台的所有渲染根发布同一次外观。 */
class AppearanceContribution extends Disposable {
  private load?: AbortController;
  private readonly inventoryWatch = this._register(new MutableDisposable());
  private readonly overlay = this._register(new MutableDisposable());
  private readonly forcedColors = matchMedia('(forced-colors: active)');
  private inventory?: PluginInventoryResultDTO;
  private images: PreparedAppearanceImages = new Map();
  private readonly unavailableImages = new Set<string>();
  private projection?: AppearanceProjection;
  private colorKey = '';
  private accessible = false;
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
    this._register(this.layout.onDidAddContainer(({ container }) => {
      this.paint(container);
      publishResourceAppearance(container.ownerDocument, getTerminalTheme(this.themes.getColorTheme()));
    }));
    this._register(this.themes.onDidColorThemeChange(() => {
      const theme = this.themes.getColorTheme();
      const accessible = this.forcedColors.matches || isHighContrast(theme.type);
      const changed = this.accessible !== accessible;
      this.accessible = accessible;
      for (const container of this.layout.containers) {
        if (changed) this.paint(container);
      }
      // 扩展窗口在 MutationObserver 中同步宿主样式，随后从所属文档读取有效外观。
      queueMicrotask(() => {
        const terminal = getTerminalTheme(this.themes.getColorTheme());
        for (const container of this.layout.containers) publishResourceAppearance(container.ownerDocument, terminal);
      });
    }));
    const forcedColorsChanged = () => this.applyColors();
    this.forcedColors.addEventListener('change', forcedColorsChanged);
    this._register(toDisposable(() => this.forcedColors.removeEventListener('change', forcedColorsChanged)));
    this.accessible = this.forcedColors.matches || isHighContrast(this.themes.getColorTheme().type);
    publishResourceAppearance(this.layout.mainContainer.ownerDocument, getTerminalTheme(this.themes.getColorTheme()));
    this._register(toDisposable(workspaceContext.subscribe(() => {
      const gatewayId = workspaceContext.getSnapshot().gatewayId;
      if (this.gatewayId !== gatewayId) {
        this.gatewayId = gatewayId;
        this.clearGatewayAssets();
        this.unavailableImages.clear();
        this.apply();
      }
    })));
    this.gatewayId = workspaceContext.getSnapshot().gatewayId;
    this._register(toDisposable(onGatewayTokenInvalidated(0, () => {
      this.clearGatewayAssets(); this.apply();
    })));
    this._register(toDisposable(onAppearanceAssetChanged(({ gatewayId, assetId, available }) => {
      if (gatewayId !== this.gatewayId) return;
      const url = this.userAssetUrl(assetId);
      if (available) {
        if (!this.unavailableImages.delete(url)) return;
      } else {
        this.unavailableImages.add(url);
      }
      this.apply();
    })));
    this.apply();
  }
  private userAssetUrl(assetId: string): string {
    return new URL('/api/gateway/ui-assets/' + encodeURIComponent(assetId), this.layout.mainContainer.ownerDocument.baseURI).href;
  }
  private clearGatewayAssets(): void {
    this.inventoryWatch.clear();
    this.inventory = undefined;
    const origin = this.layout.mainContainer.ownerDocument.location.origin;
    this.images = new Map([...this.images].filter(([key]) => {
      const url = new URL(key.startsWith('texture:') ? key.slice('texture:'.length) : key);
      return url.origin !== origin || !/^\/api\/gateway\/(?:ui-assets|theme-packages)\//.test(url.pathname);
    }));
  }
  private apply(): void {
    this.load?.abort();
    const load = this.load = new AbortController();
    void this.applyCurrent(load.signal).catch(cause => {
      if (load.signal.aborted) return;
      this.projection = undefined;
      this.images = new Map();
      for (const container of this.layout.containers) this.paint(container);
      this.applyColors();
      this.notifications.error(cause instanceof Error ? cause : errorMessage(cause));
    });
  }
  private observeInventory(gatewayId: string): void {
    if (this.inventoryWatch.value) return;
    const controller = new AbortController();
    this.inventoryWatch.value = toDisposable(() => controller.abort());
    void watchPluginInventory({ gateway_id: gatewayId }, controller.signal, inventory => {
      if (controller.signal.aborted) return;
      const previous = this.inventory?.packages;
      this.inventory = inventory;
      if (previous?.length === inventory.packages.length
        && previous.every((entry, index) => entry.digest === inventory.packages[index].digest)) return;
      this.apply();
    }).catch(error => {
      if (controller.signal.aborted) return;
      this.inventory = undefined;
      this.notifications.error(error instanceof Error ? error : errorMessage(error));
      this.apply();
    });
  }
  private inputs(settings: AppearanceSettings, resolved: ResolvedTheme | null): AppearanceAssetInputs {
    const theme = resolved?.theme;
    const assetUrl = (kind: 'background' | 'ornament' | 'texture', path?: string) => {
      if (!resolved) throw new Error('主题图片缺少已安装主题身份');
      return pluginThemeAssetUrl(resolved.selection, resolved.version, kind, path);
    };
    const background = readWorkbenchBackground({
      ...DEFAULT_BACKGROUND,
      ...(theme?.background ? { image: assetUrl('background'),
        position: theme.background.position ?? DEFAULT_BACKGROUND.position,
        size: theme.background.size ?? DEFAULT_BACKGROUND.size,
        overlay: theme.background.overlay ?? DEFAULT_BACKGROUND.overlay } : {}),
      ...settings.overrides.background,
    });
    const packageOrnament = theme?.surfaces.composer?.ornament;
    const userOrnament = settings.overrides.surfaces?.composer?.ornament;
    const ornaments = userOrnament ?? (packageOrnament && Object.fromEntries(Object.keys(packageOrnament).map(role => [role, assetUrl('ornament', role)])));
    const textures = new Map([...mergeButtonTextures(theme?.controls?.button, settings.overrides.controls?.button)]
      .map(([key, texture]) => {
        if (!texture) return [key, null] as const;
        const asset = texture.asset;
        return [key, { slice: texture.slice, field: texture.field, packageAsset: asset.kind === 'package',
          url: asset.kind === 'package' ? assetUrl('texture', asset.path) : this.userAssetUrl(asset.assetId),
          error: asset.kind === 'user' && asset.gatewayId !== this.gatewayId ? t('appearance.themeGatewayChanged') : undefined,
        }] as const;
      }));
    return { background, ornaments, packageOrnaments: userOrnament === undefined && Boolean(packageOrnament), textures };
  }
  private async applyCurrent(signal: AbortSignal): Promise<void> {
    const settings = readAppearanceSettings(this.configuration.getValue(APPEARANCE_SETTING));
    const selection = settings.theme;
    let resolved: ResolvedTheme | null = null;
    const warnings = new Set<string>();
    if (selection && selection.gateway_id === this.gatewayId) {
      this.observeInventory(selection.gateway_id);
      if (this.inventory) {
        try { resolved = resolvePluginTheme(selection, this.inventory); }
        catch (error) { warnings.add(errorMessage(error)); }
      }
    } else {
      this.inventoryWatch.clear(); this.inventory = undefined;
      if (selection && this.gatewayId) warnings.add(t('appearance.themeGatewayChanged'));
    }
    const readImage = createAppearanceAssetReader(this.images, this.unavailableImages, signal);
    const input = this.inputs(settings, resolved);
    // 只有仍要读取用户素材时，才先撤掉旧主题并保留已准备的用户外观。
    if (!resolved && this.projection?.active && (
      (input.background.image && !this.images.has(input.background.image))
      || Object.values(input.ornaments ?? {}).some(url => !this.images.has(url))
      || [...input.textures.values()].some(asset => asset && !asset.error && !this.images.has(`texture:${asset.url}`)))) {
      const cached = await prepareAppearanceAssets(input, readImage, true);
      signal.throwIfAborted();
      this.publish(settings, null, cached);
    }
    let assets = await prepareAppearanceAssets(input, readImage);
    signal.throwIfAborted();
    for (const warning of assets.warnings) warnings.add(warning);
    if (resolved && assets.withdrawTheme) {
      resolved = null;
      assets = await prepareAppearanceAssets(this.inputs(settings, null), readImage);
      signal.throwIfAborted();
      for (const warning of assets.warnings) warnings.add(warning);
    }
    this.images = assets.images;
    this.publish(settings, resolved, assets);
    for (const warning of warnings) {
      this.log.warn(warning);
      this.notifications.warn(failureSummary(warning));
    }
  }
  private publish(settings: AppearanceSettings, resolved: ResolvedTheme | null, assets: PreparedAppearanceAssets): void {
    const theme = resolved?.theme;
    const colors: IColorMap = {};
    for (const [id, value] of Object.entries({ ...theme?.colors, ...settings.overrides.colors })) colors[id] = Color.fromHex(value);
    // 浮层覆盖沿原生默认关系继承，避免基础主题的显式悬停色与插件配色混用。
    for (const channel of ['background', 'foreground'] as const) {
      const hover = `editorHoverWidget.${channel}`;
      const widget = colors[`editorWidget.${channel}`];
      if (widget) colors[hover] ??= widget;
    }
    const styles = new Map<string, string>();
    const classes = new Set<string>();
    for (const [role, surface] of Object.entries(mergeAppearanceSurfaces(theme?.surfaces, settings.overrides.surfaces))) {
      for (const [key, css] of Object.entries(resolveSurfaceMaterial(surface ?? {}))) {
        styles.set(`--boxteam-theme-${role}-${key.replaceAll('_', '-')}`, css);
        classes.add(`boxteam-theme-${role}-${key}`);
      }
    }
    if (Object.keys(assets.ornament).length) classes.add('boxteam-theme-composer-ornament');
    for (const [key, value] of Object.entries(assets.ornament)) styles.set(`--boxteam-theme-composer-ornament-${key}`, value);
    for (const [slot, value] of assets.textures) styles.set(`--boxteam-theme-button-texture-${slot.replaceAll(/[._]/g, '-')}`, value);
    this.projection = { active: Boolean(theme || Object.keys(settings.overrides).length), background: assets.background, colors, styles, classes };
    for (const container of this.layout.containers) this.paint(container);
    this.applyColors();
  }
  private applyColors(): void {
    const colors = this.projection?.colors ?? {};
    const key = JSON.stringify([this.forcedColors.matches, colors]);
    if (key !== this.colorKey) {
      this.colorKey = key;
      this.overlay.clear();
      if (Object.keys(colors).length && !this.forcedColors.matches) {
        this.overlay.value = this.themes.registerColorThemeOverlay(base => isHighContrast(base.type) ? {} : colors);
      }
    }
    const accessible = this.forcedColors.matches || isHighContrast(this.themes.getColorTheme().type);
    if (this.accessible !== accessible) {
      this.accessible = accessible;
      for (const container of this.layout.containers) this.paint(container);
    }
  }
  private paint(container: HTMLElement): void {
    for (const name of [...container.classList]) {
      if (name.startsWith('boxteam-theme-')) container.classList.remove(name);
    }
    for (const key of Array.from(container.style)) {
      if (key.startsWith('--boxteam-theme-')) container.style.removeProperty(key);
    }
    for (const material of container.querySelectorAll(':scope > .boxteam-theme-corner-material')) material.remove();
    const appearance = this.accessible ? undefined : this.projection;
    const active = appearance?.active;
    container.classList.toggle('boxteam-plugin-theme', Boolean(active));
    container.classList.toggle('boxteam-accessible-colors', this.accessible);
    applyBackground(appearance?.background ?? DEFAULT_BACKGROUND, container);
    if (!active) {
      container.style.removeProperty('--bt-surface-background-images');
      return;
    }
    container.style.setProperty('--bt-surface-background-images', 'none');
    if (appearance.background.image) container.classList.add('boxteam-theme-background');
    for (const name of appearance.classes) container.classList.add(name);
    for (const [key, value] of appearance.styles) container.style.setProperty(key, value);
    if (appearance.classes.has('boxteam-theme-sidebar-mask')) {
      for (const region of ['primary', 'auxiliary']) {
        const layer = container.ownerDocument.createElement('div');
        layer.className = `boxteam-theme-corner-material ${region}`;
        layer.setAttribute('aria-hidden', 'true');
        container.append(layer);
      }
    }
  }
  override dispose(): void {
    this.load?.abort();
    this.projection = undefined;
    for (const container of this.layout.containers) this.paint(container);
    super.dispose();
  }
}
registerWorkbenchContribution2('boxteam.appearance', AppearanceContribution, WorkbenchPhase.BlockRestore);
