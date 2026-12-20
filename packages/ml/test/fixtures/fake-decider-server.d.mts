export function answerQuestion(name: string, question: unknown, bias?: unknown): unknown;
export function createFakeDecider(options?: { model?: string; bias?: Record<string, object>; onRequest?: (body: unknown) => void }): {
  listen(port?: number): Promise<string>;
  close(): Promise<void>;
};
