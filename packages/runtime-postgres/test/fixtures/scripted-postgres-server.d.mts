export interface ScriptedPostgresSession {
  readonly statements: string[];
  readonly socket: { end(): void; destroy(): void };
  readonly open: boolean;
  readonly inTransaction: boolean;
}

export function startScriptedPostgresServer(options?: { readonly port?: number }): Promise<{
  readonly port: number;
  readonly sessions: ScriptedPostgresSession[];
  readonly server: { close(cb?: () => void): void };
  close(): void;
}>;
