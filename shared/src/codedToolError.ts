/** A failure the model reads as `CODE: message`. */
export class CodedToolError extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
    }
}
