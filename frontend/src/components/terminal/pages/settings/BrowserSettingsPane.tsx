import { useChoiceEntrance, ChoiceRows } from './SettingsMotion';
import { Segmented } from '../../../ui/Segmented';
import { usePrefs } from '../../../../state/prefs';
import { SettingsRow, SettingsSection } from './SettingsSection';

export function BrowserSettingsPane() {
  const choice = useChoiceEntrance();
  const { prefs, setPref } = usePrefs();
  return (
    <SettingsSection title="Browser">
      <SettingsRow
        label="Open links in"
        tip="Used for links in Michi and links opened by agents with open_url."
        description={<ChoiceRows pointer={choice.pointer}>{prefs.linkOpenTarget === 'internal' && 'If Michi Browser is unavailable, links open in your system browser.'}</ChoiceRows>}
        control={<Segmented label="Open links in" value={prefs.linkOpenTarget}
          opts={[{ value: 'internal', label: 'Michi Browser' }, { value: 'external', label: 'System browser' }]}
          onChange={(value) => { choice.mark(); setPref('linkOpenTarget', value); }} />}
      />
    </SettingsSection>
  );
}
