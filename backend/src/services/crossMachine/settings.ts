import type { CrossMachineSettings } from 'michi-shared';
import { getMichiConnectionConfigPath } from '../configPaths';
import { readJsonConfig, updateJsonConfig } from '../jsonConfigStore';

export function getCrossMachineSettings(): CrossMachineSettings {
  const config = readJsonConfig(getMichiConnectionConfigPath())?.crossMachine;
  if (config !== undefined && (!config || typeof config !== 'object' || Array.isArray(config))) {
    throw new Error('Invalid cross-machine settings');
  }
  const stored = config?.requireApproval;
  if (stored !== undefined && typeof stored !== 'boolean') throw new Error('Invalid cross-machine approval setting');
  return { requireApproval: stored ?? false };
}

export function updateCrossMachineSettings(requireApproval: boolean): CrossMachineSettings {
  updateJsonConfig(getMichiConnectionConfigPath(), config => ({
    ...config, crossMachine: { ...config.crossMachine, requireApproval },
  }));
  return getCrossMachineSettings();
}

/** A missing setting accepts requests; an unreadable setting preserves the approval gate. */
export function crossMachineRequestsNeedApproval(): boolean {
  try { return getCrossMachineSettings().requireApproval; }
  catch { return true; }
}
