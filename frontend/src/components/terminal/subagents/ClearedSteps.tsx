import { HistoryIcon } from '../icons';

export function ClearedSteps() {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--term-accent-text)', fontSize: 'var(--fs-sm)' }}>
      <HistoryIcon size={12} aria-hidden />Steps cleared after 7 days
    </span>
  );
}
