export function verifyCompatibleProvider(
  adapter: typeof import('../../src/index.js').applicationAITextAdapter,
  chat: typeof import('@tanstack/ai').chat,
  api: string,
): Promise<{ api: string; requests: number; text: string; completed: boolean }>;
