import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';

const reply = [
  '#### 上线前的两项检查',
  '| 阶段 | 检查内容 | 谁来确认 |\n| --- | --- | --- |\n| 准备 | 核对变更范围与发布记录 | 项目负责人 |\n| 验证 | 检查关键流程和验收结果 | 发布负责人 |',
  '两项检查完成后，把结果记录到发布说明里，方便下一位同事接手。',
].join('\n\n');

async function openTable(page: Page, text = reply) {
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ terminalPalette: 'monokai', reduceMotion: true, onboardingCompletedAt: 1 })));
  await installMockApi(page, { streamEvents: [
    { event: 'chunk', data: { text } },
    { event: 'done', data: { stopReason: 'end_turn' } },
  ] });
  await bootWithWorkspace(page);
  await page.locator('[contenteditable="true"]').first().fill('列出上线前的检查');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  const message = page.locator('.terminal-message-assistant');
  await expect(message.locator('table[data-cards]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return message;
}

test('opens actions below the header and restores focus and reading position on Escape', async ({ page }, info) => {
  const message = await openTable(page);
  const frame = message.locator('[data-michi-table-feature]');
  const toggle = frame.getByRole('button', { name: 'Table actions' });
  const actions = frame.getByRole('group', { name: 'Table actions' });
  const paragraph = message.getByText('两项检查完成后，', { exact: false });
  await frame.scrollIntoViewIfNeeded();
  const before = (await paragraph.boundingBox())!;
  const header = frame.getByRole('columnheader').last();
  await expect(header.getByRole('button', { name: 'Table actions' })).toBeVisible();
  await frame.getByRole('cell', { name: '准备' }).hover();
  await expect(actions).toHaveCount(0);
  expect(await paragraph.boundingBox()).toEqual(before);
  await message.locator('.prose').screenshot({ path: info.outputPath('desktop-closed.png') });

  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const headerBox = (await header.boundingBox())!;
  const strip = (await actions.boundingBox())!;
  expect(strip.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
  expect(strip.y + strip.height).toBeLessThanOrEqual((await frame.getByRole('cell', { name: '准备' }).boundingBox())!.y);
  expect((await paragraph.boundingBox())!.y).toBeGreaterThan(before.y);
  await message.locator('.prose').screenshot({ path: info.outputPath('desktop-open.png') });
  await page.keyboard.press('Tab');
  await expect(actions.getByRole('button', { name: 'Copy table' })).toBeFocused();
  const downloaded = page.waitForEvent('download');
  await actions.getByRole('button', { name: 'Download table' }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('table.md');
  expect(await readFile((await file.path())!, 'utf8')).toBe(reply.split('\n\n')[1]);

  await actions.getByRole('button', { name: 'View table fullscreen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Table fullscreen' });
  await expect(dialog.getByRole('table').getByRole('row')).toHaveCount(3);
  await expect(dialog.getByRole('table').getByRole('button')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(actions).toHaveCount(0);
  expect(await paragraph.boundingBox()).toEqual(before);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 320, height: 812 }, hasTouch: true, isMobile: true });

  test('opens from the first card and makes room for actions below its value', async ({ page }, info) => {
    const message = await openTable(page);
    const first = message.locator('tbody tr').first();
    const lead = first.locator('td').first();
    const next = first.locator('td').nth(1);
    const toggle = lead.getByRole('button', { name: 'Table actions' });
    const target = (await toggle.boundingBox())!;
    expect(target.width).toBeGreaterThanOrEqual(40);
    expect(target.height).toBeGreaterThanOrEqual(40);
    const value = (await lead.locator('.michi-table-cell').boundingBox())!;
    expect(value.x + value.width).toBeLessThanOrEqual(target.x);
    await toggle.tap();
    const actions = lead.getByRole('group', { name: 'Table actions' });
    await expect(actions.getByRole('button')).toHaveCount(3);
    const strip = (await actions.boundingBox())!;
    expect(strip.y).toBeGreaterThanOrEqual(target.y + target.height);
    expect(strip.y + strip.height).toBeLessThanOrEqual((await next.boundingBox())!.y);
    for (const button of await actions.getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(40);
      expect(box.x).toBeGreaterThanOrEqual(strip.x);
      expect(box.x + box.width).toBeLessThanOrEqual(strip.x + strip.width);
    }
    await message.locator('.prose').screenshot({ path: info.outputPath('phone-open.png') });
    await actions.getByRole('button', { name: 'View table fullscreen' }).tap();
    await expect(page.getByRole('dialog', { name: 'Table fullscreen' })).toBeVisible();
  });

  test("gives every card one label column, its longest label's width, so the values line up", async ({ page }) => {
    const message = await openTable(page);
    const m = await message.locator('table[data-cards]').evaluate((table) => {
      const cells = [...table.querySelectorAll('tbody td')];
      // The label is the cell's ::before: the gap from the cell's start to its value.
      const labels = cells.map((td) => td.querySelector('.michi-table-cell')!.getBoundingClientRect().left - td.getBoundingClientRect().left);
      const widest = Math.max(...cells.map((td) => {
        const probe = document.createElement('span');
        probe.textContent = td.getAttribute('data-label');
        probe.style.cssText = `position:absolute;white-space:nowrap;font:${getComputedStyle(td, '::before').font}`;
        document.body.append(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        return width;
      }));
      return { starts: cells.map((td) => Math.round(td.querySelector('.michi-table-cell')!.getBoundingClientRect().left)), labels, widest, table: table.getBoundingClientRect().width };
    });
    expect(new Set(m.starts).size, JSON.stringify(m)).toBe(1);
    // The label column is the widest label plus the 10px gap, never past 32% of the card.
    expect(m.labels[0], JSON.stringify(m)).toBeLessThanOrEqual(Math.min(m.widest, m.table * 0.32) + 10 + 1);
  });

  test('a long heading without a space stays in its column', async ({ page }) => {
    const message = await openTable(page, '| Key | authentication_configuration_identifier |\n| --- | --- |\n| a | The value keeps most of the row. |');
    const label = await message.locator('table[data-cards] tbody td').last().evaluate((td) =>
      (td.querySelector('.michi-table-cell')!.getBoundingClientRect().left - td.getBoundingClientRect().left) / td.closest('table')!.getBoundingClientRect().width);
    expect(label).toBeLessThan(0.36);
  });
});
