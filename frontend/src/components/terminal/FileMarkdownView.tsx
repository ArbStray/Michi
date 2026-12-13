import MarkdownContent from '../MarkdownContent';
import { usePrefs } from '../../state/prefs';
import { DARK_PALETTES } from './tokens';

/**
 * A Markdown file as it reads, the way a File pane renders it: shared by
 * FilePane and a saved page's ResourceBody, so a file reads the same in both.
 */
export default function FileMarkdownView({ text }: { text: string }) {
  const { prefs } = usePrefs();
  const dark = DARK_PALETTES.has(prefs.terminalPalette);
  return <MarkdownContent text={text} className={`prose prose-sm max-w-none wrap-break-word${dark ? ' prose-invert' : ''}`} />;
}
