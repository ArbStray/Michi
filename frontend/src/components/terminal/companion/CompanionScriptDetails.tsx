import { CompanionVisibleText } from './CompanionVisibleText';

export function CompanionScriptDetails({ script }: { script: string }) {
  const lines = script === '' ? 0 : script.replace(/\r?\n$/, '').split('\n').length;
  return (
    <details>
      <summary>bash · {lines} lines</summary>
      <pre className="companion-card__text"><CompanionVisibleText text={script} /></pre>
    </details>
  );
}
