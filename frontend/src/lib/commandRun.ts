/** Console transcripts run only explicit dollar prompts; their output is not shell input. */
export function commandFromCode(source: string, language: string): string {
  const command = language.toLowerCase() === 'console'
    ? source.split('\n').filter((line) => line.startsWith('$ ')).map((line) => line.slice(2)).join('\n')
    : source;
  return command.replace(/\n$/, '');
}

/** FNV-1a over UTF-16 code units: synchronous, stable across browsers and reloads. */
export function commandRunId(workspaceId: string, nodeId: string, messageId: string, command: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const char of `${workspaceId}\n${nodeId}\n${messageId}\n${command}`.split('')) {
    hash ^= BigInt(char.charCodeAt(0));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `run-${hash.toString(16).padStart(16, '0')}`;
}

export function hiddenCommandCharacter(char: string): boolean {
  const code = char.codePointAt(0)!;
  return (code < 0x20 && code !== 0x09 && code !== 0x0a)
    || (code >= 0x7f && code <= 0x9f)
    || (code >= 0x200b && code <= 0x200f)
    || (code >= 0x202a && code <= 0x202e)
    || (code >= 0x2066 && code <= 0x2069)
    || code === 0x2060 || code === 0xfeff;
}

export function hiddenCommandCharacters(command: string): number {
  return Array.from(command).filter(hiddenCommandCharacter).length;
}

export function commandNeedsConfirmation(command: string, overflow: boolean): boolean {
  return command.includes('\n') || overflow || hiddenCommandCharacters(command) > 0;
}

/** Output is text, including after escape removal; it never becomes markup. */
export function cleanCommandOutput(output: string): string {
  return output
    // OSC ends with BEL or ST; also hide an unfinished escape at the stream tail.
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*$/g, '')
    .replace(/\r\n/g, '\n')
    .split('\n').map((line) => line.slice(line.lastIndexOf('\r') + 1)).join('\n');
}
