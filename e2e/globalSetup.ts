import { execFileSync } from 'node:child_process';
import path from 'node:path';

// Fixtures import michi-shared from shared/dist, so every run builds it first: through npm run test:e2e,
// a direct `npx playwright test`, and a run that reuses a dev server. Nothing changed makes it a no-op (tsc -b).
export default function globalSetup() {
  execFileSync('npm', ['run', '-s', 'shared:build'], {
    cwd: path.resolve(__dirname, '..'),
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}
