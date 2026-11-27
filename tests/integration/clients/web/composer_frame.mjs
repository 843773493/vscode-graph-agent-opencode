import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from 'playwright/test';
import { testControl } from '../../../support/e2e_control/browser_client.mjs';

/** 在真实 Composer 上试验装饰，不把测试 CSS 或选择写入产品配置。 */
export async function previewComposerFrame({ page, artifacts, sessionId, modelUrl }) {
  const fixture = path.resolve('tests/fixtures/appearance');
  let css = await readFile(path.join(fixture, 'composer-frame.css'), 'utf8');
  for (const [key, file] of [['FRAME', 'composer-frame.svg'], ['LEAVES', 'composer-leaves.svg'],
    ['VINE_TIP', 'composer-vine-tip.svg'], ['VINE_TILE', 'composer-vine-tile.svg']]) {
    css = css.replace(`__${key}__`, `data:image/svg+xml,${encodeURIComponent(await readFile(path.join(fixture, file), 'utf8'))}`);
  }
  const threads = page.locator(`section.boxteam-thread[data-session-id="${sessionId}"]`);
  const result = { layouts: [], devicePixelRatio: await page.evaluate(() => devicePixelRatio) };
  const errors = [];
  const attach = async thread => thread.locator('.new-chat-input-area').evaluate((composer, css) => {
    const root = composer.getRootNode();
    if (!root.querySelector('style[data-composer-frame-preview]')) {
      const style = document.createElement('style');
      style.dataset.composerFramePreview = '';
      style.textContent = css;
      root.append(style);
    }
    composer.classList.add('composer-frame-preview');
    const decoration = document.createElement('span');
    decoration.className = 'composer-ornament';
    decoration.setAttribute('aria-hidden', 'true');
    for (const side of ['left', 'right']) {
      const vine = document.createElement('span');
      vine.className = `composer-vine composer-vine-${side}`;
      decoration.append(vine);
    }
    composer.append(decoration);
  }, css);
  const inspect = async (name, thread) => {
    result.phase = name;
    const composer = thread.locator('.new-chat-input-area');
    await expect(composer.locator('.composer-ornament')).toHaveCSS('pointer-events', 'none');
    await thread.getByTestId('composer-input').click();
    await expect(thread.getByTestId('composer-input')).toBeFocused();
    await thread.getByTestId('composer-send').click({ trial: true });
    const geometry = await composer.evaluate(node => {
      const frame = node.querySelector('.composer-ornament');
      const leaves = getComputedStyle(frame, '::after');
      return { composer: node.getBoundingClientRect().toJSON(), frame: frame.getBoundingClientRect().toJSON(),
        input: node.querySelector('[data-testid="composer-input"]').getBoundingClientRect().toJSON(),
        corners: getComputedStyle(frame).borderImageWidth,
        leavesWidth: parseFloat(leaves.width), leavesHeight: parseFloat(leaves.height), leavesCenter: parseFloat(leaves.left),
        leavesTop: parseFloat(leaves.top),
        vines: [...frame.querySelectorAll('.composer-vine')].map(vine => ({
          bounds: vine.getBoundingClientRect().toJSON(),
          capWidth: parseFloat(getComputedStyle(vine, '::before').width),
          fillLeft: parseFloat(getComputedStyle(vine, '::after').left),
          fillWidth: parseFloat(getComputedStyle(vine, '::after').width),
          fillRepeat: getComputedStyle(vine, '::after').backgroundRepeat,
        })) };
    });
    assert.equal(geometry.corners, '32px');
    assert(Math.abs(geometry.leavesWidth / geometry.leavesHeight - 160 / 70) < .01);
    assert(Math.abs(geometry.leavesCenter - geometry.frame.width / 2) < 1);
    assert(Math.abs(geometry.frame.width - geometry.composer.width - 4) < 1);
    assert(geometry.input.top >= geometry.frame.top + 35, '输入文字必须避开中央叶簇');
    const [left, right] = geometry.vines;
    assert.equal(geometry.vines.length, 2);
    assert(Math.abs((right.bounds.right - left.bounds.left) / geometry.frame.width - .8) < .001,
      '枝叶两端之间的总跨度应保持为边框宽度的 80%');
    assert(Math.abs(left.bounds.width - right.bounds.width) < .1, '左右枝叶应对称');
    assert(Math.abs((left.bounds.right + right.bounds.left) / 2 - (geometry.frame.left + geometry.frame.width / 2)) < .1);
    assert(right.bounds.left > left.bounds.right, '中央必须保留叶簇的留白');
    assert(Math.abs(geometry.frame.top + geometry.leavesTop + geometry.leavesWidth * .3
      - left.bounds.top - left.bounds.height / 2) < .1, '叶簇根部应与藤蔓衔接');
    for (const vine of geometry.vines) {
      assert.equal(vine.fillRepeat, 'repeat-x', '叶片应平铺而非横向拉伸');
      assert(Math.abs(vine.capWidth / vine.bounds.height - 70 / 32) < .01, '枝叶端部应保持原比例');
      assert.equal(vine.capWidth - vine.fillLeft, 1, '枝叶端部与平铺枝叶中段应重叠 1px');
      assert(vine.fillWidth > 0, '当前布局应保留可伸缩平铺枝叶中段');
      assert(Math.abs(vine.fillLeft + vine.fillWidth - vine.bounds.width) < .1);
    }
    await page.screenshot({ path: path.join(artifacts, `composer-frame-${name}.png`) });
    await thread.locator('footer.composer').screenshot({ path: path.join(artifacts, `composer-frame-${name}-detail.png`) });
    result.layouts.push({ name, viewport: page.viewportSize(), ...geometry });
  };
  try {
    await page.setViewportSize({ width: 1480, height: 900 });
    await attach(threads.first());
    await threads.first().getByTestId('composer-input').fill('枝叶映着湖面，让输入框融入这片风景。');
    await inspect('desktop', threads.first());
    await testControl({ action: 'plan_chat', session_id: sessionId,
      thread_id: await threads.first().getAttribute('data-thread-id'), model: 'theme-preview', url: modelUrl,
      responses: [{ response_id: 'composer-frame-preview', deltas: [{ role: 'assistant', content: '装饰边框下的输入与发送正常。' }], finish_reason: 'stop' }] });
    await threads.first().getByTestId('composer-send').click();
    await expect(threads.first().locator('.chat-response-bubble').filter({ hasText: '装饰边框下的输入与发送正常。' })).toBeVisible({ timeout: 60000 });
    await expect(threads.first().locator('#interruptButton')).toBeHidden({ timeout: 60000 });
    await threads.first().getByTestId('composer-input').fill(Array.from({ length: 18 }, (_, i) => `第 ${i + 1} 行：边缘随输入增高，叶簇与藤蔓保持比例。`).join('\n'));
    await inspect('tall', threads.first());
    assert(result.layouts.at(-1).composer.height > result.layouts[0].composer.height + 80);
    await threads.first().getByTestId('composer-input').fill('窄窗口与分屏也能输入。');
    await page.setViewportSize({ width: 1920, height: 960 });
    await inspect('wide', threads.first());
    await page.setViewportSize({ width: 620, height: 760 });
    await inspect('narrow', threads.first());
    assert(result.layouts.at(-1).composer.width < 400, '窄屏必须实际触发 Composer 容器规则');
    await page.setViewportSize({ width: 1480, height: 900 });
    await page.evaluate(() => globalThis.workbench.commands.executeCommand('workbench.action.splitEditorRight'));
    await expect(threads).toHaveCount(2);
    await attach(threads.nth(1));
    await threads.nth(1).getByTestId('composer-input').fill('右侧分屏。');
    await inspect('split', threads.nth(1));
    const split = result.layouts.at(-1).composer;
    const rightThread = await threads.nth(1).boundingBox();
    const leftThread = await threads.first().boundingBox();
    assert(Math.abs(rightThread.width - leftThread.width) < 2, '两个编辑器组应均分可用区域');
    assert(split.width < result.layouts[0].composer.width, '分屏后边框应跟随输入框收窄');
    assert(split.left >= rightThread.x && split.right <= rightThread.x + rightThread.width, '输入框不得溢出所属编辑器组');
    result.sentAndReplied = true;
    result.phase = 'complete';
  } catch (error) {
    errors.push(error);
  } finally {
    try {
      for (const composer of (await page.locator('.composer-frame-preview').all()).reverse()) {
        await composer.getByTestId('composer-input').fill('');
        await composer.evaluate(node => {
          node.classList.remove('composer-frame-preview');
          node.querySelector('.composer-ornament')?.remove();
          node.getRootNode().querySelector('style[data-composer-frame-preview]')?.remove();
        });
      }
      await page.evaluate(() => globalThis.workbench.commands.executeCommand('workbench.action.joinAllGroups'));
      await expect(page.locator('.composer-frame-preview')).toHaveCount(0);
    } catch (error) {
      errors.push(error);
    }
    result.errors = errors.map(error => String(error.stack ?? error));
    await writeFile(path.join(artifacts, 'composer-frame-result.json'), JSON.stringify(result, null, 2));
  }
  if (errors.length) throw new AggregateError(errors, 'Composer 装饰试验或清理失败');
  return result;
}
