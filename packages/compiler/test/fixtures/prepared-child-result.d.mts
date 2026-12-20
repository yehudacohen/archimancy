export interface ChildResultPersistence {
  writeFile(bytes: string): Promise<unknown>;
  sync(): Promise<unknown>;
  close(): Promise<unknown>;
}
interface CommonResult {
  strips: number;
  stripSources: { bytes: number; sha256: string }[];
  authoringToolAbsent: boolean;
}
export type PreparedChildResult = CommonResult & ({
  ok: true; elapsedMs: number; construct: Record<string, unknown>;
  query: Record<string, unknown>;
  route: { handler: Record<string, unknown>; authorize: Record<string, unknown> };
  applicationModuleValue: string;
} | { ok: false; error: { name: string; message: string } });
export const maximumChildResultBytes: number;
export function decodeChildResult(text: string, nonce: string): PreparedChildResult;
export function persistChildResult(handle: ChildResultPersistence, bytes: string): Promise<void>;
export function writeChildResult(root: string, nonce: string, result: PreparedChildResult): Promise<void>;
export function readChildResult(root: string, nonce: string, exitCode: number): Promise<PreparedChildResult>;
export function readChildResultText(root: string, nonce: string, exitCode: number): Promise<string>;
