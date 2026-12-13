/** A turn's agent messages. Completed text is authoritative, while older
 * app-servers may supply only deltas or omit the final-answer phase. */
export class CodexAgentMessages {
  private readonly texts = new Map<string, string>();
  private finalId?: string;

  delta(id: unknown, text: string): void {
    const key = typeof id === 'string' ? id : '';
    this.texts.set(key, (this.texts.get(key) ?? '') + text);
  }

  complete(item: Record<string, unknown>): string {
    const key = typeof item.id === 'string' ? item.id : '';
    const streamed = this.texts.get(key) ?? '';
    const text = typeof item.text === 'string' ? item.text : streamed;
    if (item.phase === 'commentary') this.texts.delete(key);
    else {
      this.texts.set(key, text);
      if (item.phase === 'final_answer') this.finalId = key;
    }
    return text.startsWith(streamed) ? text.slice(streamed.length) : '';
  }

  answer(): string {
    return this.finalId !== undefined ? this.texts.get(this.finalId) ?? '' : Array.from(this.texts.values()).at(-1) ?? '';
  }
}
