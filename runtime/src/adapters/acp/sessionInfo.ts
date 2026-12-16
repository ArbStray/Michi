import type { AcpConfigOption, AcpConfigValue, AcpSessionInfo } from './types';

export function configValues(option?: AcpConfigOption): AcpConfigValue[] {
    return (option?.options ?? []).flatMap((value) => 'group' in value ? value.options : [value])
        .filter((value) => typeof value?.value === 'string');
}

/** ACP config options as the host's mode/model catalog. */
export function normalizeSessionInfo(result: AcpSessionInfo): AcpSessionInfo {
    if (!Array.isArray(result.configOptions)) return result;
    const model = result.configOptions.find((c) => c.id === 'model' || c.category === 'model');
    const mode = result.configOptions.find((c) => c.id === 'mode' || c.category === 'mode');
    return {
        ...result,
        ...(model ? { models: {
            currentModelId: model.currentValue,
            availableModels: configValues(model).map((v) => ({ ...v, modelId: v.value })),
        } } : {}),
        ...(mode ? { modes: {
            currentModeId: mode.currentValue,
            availableModes: configValues(mode).map((v) => ({ ...v, id: v.value })),
        } } : {}),
    };
}
