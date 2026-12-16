import { expect, test, type Page } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';
import { installTerminalFixture, terminalInputs, terminalLists } from '../fixtures/terminalFixtures';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

/** The title menu, which offers Terminal among its tiles. */
async function openMenu(page: Page) {
  await installMockApi(page);
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('phone terminal');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
  await page.getByRole('button', { name: /^Switch pane or view,/ }).click();
  return page.getByRole('dialog', { name: 'Branches and panes' });
}

test('with Terminal off for phones, the title menu says why instead of opening a dead pane', async ({ page }, testInfo) => {
  await installTerminalFixture(page, { allowed: false });
  const menu = await openMenu(page);
  const terminal = menu.getByRole('button', { name: 'Terminal', exact: true });
  await expect(terminal).toHaveAccessibleDescription('Off');
  await expect(terminal).toHaveAttribute('aria-disabled', 'true');
  // Disabled, the tile still answers a tap with why; Playwright clicks a disabled control only when forced.
  await terminal.click({ force: true });
  await expect(menu.getByRole('note')).toContainText('Settings › Phone access › Terminal');
  await expect(terminal).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-pane-kind="terminal"], [data-pane-kind="launcher"]')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('phone-terminal-off.png'), animations: 'disabled' });
});

test('a phone types into the shell, with the keys its keyboard lacks above it', async ({ page }, testInfo) => {
  await installTerminalFixture(page, { allowed: true });
  const menu = await openMenu(page);
  // Before the backend answers, Terminal opens the chooser; this tap is the one after.
  await expect.poll(() => terminalLists(page)).toBeGreaterThan(0);
  await menu.getByRole('button', { name: 'Terminal', exact: true }).click();
  const pane = page.locator('[data-pane-kind="terminal"][data-terminal-status="ready"]');
  await expect(pane).toBeVisible();
  await expect(pane.locator('.xterm-rows')).toContainText('~/Michi $');
  await expect(pane.getByText('Also on desktop')).toBeVisible();

  // Focus the shell as a tap would; the key row must not take the focus (the keyboard would close).
  await pane.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('ls');
  const keys = pane.getByRole('toolbar', { name: 'Terminal keys' });
  await keys.getByRole('button', { name: 'Up' }).tap();
  await keys.getByRole('button', { name: 'ctrl' }).tap();
  await expect(keys.getByRole('button', { name: 'ctrl' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.type('c');
  await expect.poll(() => terminalInputs(page).then((inputs) => inputs.join(''))).toBe('ls\x1b[A\x03');
  expect(await page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea'))).toBe(true);
  await expect(keys.getByRole('button', { name: 'ctrl' })).toHaveAttribute('aria-pressed', 'false');
  await page.screenshot({ path: testInfo.outputPath('phone-terminal.png') });
});

test('the shell draws - % = ~ one cell wide, with no gap after them', async ({ page }, testInfo) => {
  await installTerminalFixture(page, { allowed: true });
  const menu = await openMenu(page);
  // The mono face is loaded long before a terminal opens in use; xterm measures glyphs once, as it mounts.
  await page.evaluate(() => document.fonts.load("13px 'Geist Mono'"));
  await expect.poll(() => terminalLists(page)).toBeGreaterThan(0);
  await menu.getByRole('button', { name: 'Terminal', exact: true }).click();
  const pane = page.locator('[data-pane-kind="terminal"][data-terminal-status="ready"]');
  await expect(pane.locator('.xterm-rows')).toContainText('~/Michi $');
  await pane.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('dev-dsk 100% a==b ~/x');
  await expect(pane.locator('.xterm-rows')).toContainText('dev-dsk 100% a==b ~/x');
  // xterm measures a glyph as 32 copies of it and pads one it finds narrower than a cell with
  // letter-spacing. Geist Mono's "liga" joins "--" and "%%", so with ligatures on these get a gap.
  const padded = await pane.locator('.xterm-rows span').evaluateAll((spans) =>
    spans.filter((span) => (span as HTMLElement).style.letterSpacing).map((span) => span.textContent));
  await page.screenshot({ path: testInfo.outputPath('phone-terminal-punctuation.png') });
  expect(padded).toEqual([]);
});
