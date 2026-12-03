import { compareBuild } from 'oss-semver-7.5.2';
import type { PluginBinding, PluginInventoryResultDTO, PluginPackageManifest, ServicePluginManifest } from '../../../../web/src/types/protocol_generated/boxteam/gateway/v2/service_plugin.js';
import type { PluginThemeSelection } from '../../../../web/src/theme/appearance.js';

export interface InstalledPlugin {
  manifest: PluginPackageManifest;
  plugin: ServicePluginManifest;
}

export function comparePluginVersionsNewestFirst(left: string, right: string): number {
  return compareBuild(right, left);
}

/** 库存保留所有版本；用户列表按身份合并，各插件独立选择自己的绑定版本。 */
export function installedPluginGroups(inventory: PluginInventoryResultDTO, bindings: readonly PluginBinding[], scope: string) {
  const packages = new Map<string, PluginPackageManifest[]>();
  for (const item of inventory.packages) {
    if (!item.manifest) continue;
    const versions = packages.get(item.manifest.package_id) ?? [];
    versions.push(item.manifest);
    packages.set(item.manifest.package_id, versions);
  }
  return [...packages.values()].map(versions => {
    versions.sort((left, right) => comparePluginVersionsNewestFirst(left.version, right.version));
    const ids = new Set(versions.flatMap(manifest => manifest.plugins.filter(plugin => plugin.instance_scope === scope).map(plugin => plugin.id)));
    const plugins: InstalledPlugin[] = [];
    for (const id of ids) {
      const binding = bindings.find(item => item.package_id === versions[0].package_id && item.plugin_id === id);
      const manifest = versions.find(item => (!binding || item.version === binding.package_version)
        && item.plugins.some(plugin => plugin.id === id && plugin.instance_scope === scope));
      // 缺失的绑定版本由原缺失声明入口展示，不用其它版本冒充。
      if (manifest) plugins.push({ manifest, plugin: manifest.plugins.find(plugin => plugin.id === id && plugin.instance_scope === scope)! });
    }
    return { manifest: versions[0], versions, plugins };
  });
}

/** 先确定每个包的最新版本，再枚举贡献；不从旧包复活已删除的主题。 */
export function installedThemes(inventory: PluginInventoryResultDTO, gatewayId: string) {
  return installedPluginGroups(inventory, [], 'gateway').flatMap(({ manifest }) => manifest.plugins.flatMap(plugin =>
    (plugin.instance_scope === 'gateway' ? plugin.contributes?.themes ?? [] : []).map(theme => ({
      selection: { gateway_id: gatewayId, package_id: manifest.package_id, plugin_id: plugin.id, theme_id: theme.id } satisfies PluginThemeSelection,
      version: manifest.version, packageName: manifest.name, theme,
    }))));
}
