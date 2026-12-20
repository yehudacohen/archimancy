export interface ScriptedPostgresSession {
  readonly statements: string[];
  readonly socket: { end(): void; destroy(): void };
  readonly open: boolean;
  readonly inTransaction: boolean;
}

export function startScriptedPostgresServer(): Promise<{
  readonly port: number;
  readonly sessions: ScriptedPostgresSession[];
  close(): void;
}>;
