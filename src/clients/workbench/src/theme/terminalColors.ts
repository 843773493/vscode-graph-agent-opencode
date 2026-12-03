import { Color } from '../../upstream/src/vs/base/common/color.js';
import type { IColorTheme } from '../../upstream/src/vs/platform/theme/common/themeService.js';
import type { ITheme } from '@xterm/xterm';
import { ansiColorIdentifiers } from '../../upstream/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.js';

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
