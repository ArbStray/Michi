import { test, expect } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

/**
 * The cloud after a remote workspace's name sits flat on that name's baseline
 * (owner 2026-12-15, mocks/remote-ws-mark-v2 M2), beside the 14px workspace
 * row and the 12px workspace line under a Recent thread alike. A centred 12px
 * box hung it 1px under the 12px line; jsdom has no layout.
 */

const NODE = 'cloud-node';
const now = Date.now();
const connections = [{ id: 'devbox', name: 'devbox', transport: 'ssh', sshHost: 'dev-host', hasToken: true, createdAt: 1, updatedAt: 1 }];
const remote = {
  workspace: { id: 'cloud-ws', name: 'Michi-Remote', cwd: '/srv/michi', active_tree_id: 'cloud-tree', created_at: now },
  trees: [{ id: 'cloud-tree', workspace_id: 'cloud-ws', root_node_id: NODE, name: 'Cloud thread', created_at: now, last_active_at: now }],
  nodes: [{ id: NODE, workspace_id: 'cloud-ws', tree_id: 'cloud-tree', kind: 'chat', title: 'Cloud thread', runtime_id: 'claude', status: 'idle', created_at: now }],
  edges: [], contexts: [], messages: [], artifacts: [],
};

for (const uiFont of ['Geist', 'Inter']) {
  for (const sidebarView of ['activity', 'structure'] as const) {
    test(`in ${uiFont}, the ${sidebarView} sidebar's remote cloud sits on its name's baseline`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1100, height: 800 });
      await installMockApi(page, { workspaces: [], custom: async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/backend-connections') { await route.fulfill({ json: { connections } }); return true; }
        if (path === '/api/backend-connections/devbox/proxy/workspaces/all') { await route.fulfill({ json: { workspaces: [remote] } }); return true; }
        if (path === '/api/backend-connections/devbox/proxy/workspaces') { await route.fulfill({ json: { workspaces: [{ id: 'cloud-ws', name: 'Michi-Remote', cwd: '/srv/michi' }] } }); return true; }
        return false;
      } });
      await page.addInitScript(({ uiFont, sidebarView }) => localStorage.setItem('michi:v1:prefs', JSON.stringify({
        onboardingCompletedAt: 1, reduceMotion: true, sidebarCollapsed: false, uiFont, sidebarView,
      })), { uiFont, sidebarView });
      await page.goto('/');
      const mark = page.locator('.terminal-sidebar [data-testid="workspace-remote-mark"]').first();
      await expect(mark).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const m = await mark.evaluate((cloud) => {
        // The name is the text just before the cloud.
        const name = cloud.previousElementSibling!;
        // A zero-size inline-block's bottom edge sits on its line's baseline.
        const probe = document.createElement('i');
        probe.style.cssText = 'display:inline-block;width:0;height:0';
        name.appendChild(probe);
        const baseline = probe.getBoundingClientRect().bottom;
        probe.remove();
        const svg = cloud.querySelector('svg')!;
        const scale = svg.getBoundingClientRect().height / svg.viewBox.baseVal.height;
        const halfStroke = (Number(svg.getAttribute('stroke-width')) * scale) / 2;
        return {
          fontSize: getComputedStyle(name).fontSize,
          drop: svg.querySelector('path')!.getBoundingClientRect().bottom + halfStroke - baseline,
        };
      });
      await mark.locator('..').screenshot({ path: testInfo.outputPath('remote-cloud.png') });
      // Recent's workspace line and By workspace's muted workspace name (owner 2026-12-23) are both 13px.
      expect(m.fontSize).toBe('13px');
      expect(Math.abs(m.drop), `cloud bottom ${m.drop.toFixed(2)}px from the baseline`).toBeLessThanOrEqual(0.3);
    });
  }
}
