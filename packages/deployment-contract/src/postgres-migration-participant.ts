/** Preview compiler/kernel interoperability metadata; not migration activation. */
export interface ApplicationPostgresMigrationPhase {
  readonly schemaVersion: 'archimancy.postgresMigrationPhase/v1alpha1';
  readonly application: string;
  readonly key: string;
  readonly lockScope: string;
  readonly providerNodeId: string;
  readonly authorityName: string;
  readonly artifactDigest: string;
  readonly moduleDigest: string;
  readonly mappingDigest: string;
  /** Only the owning compiled snapshot supplies this complete-coverage pin. */
  readonly coverageDigest?: string;
  /** Completed normal schema phase, independently rechecked under the owning lock. */
  readonly frameworkDigest: string;
  readonly preparationSources: readonly { readonly key: string; readonly digest: string }[];
  readonly operationId: `archimancy://${string}`;
  /** Retained native facade identity, pinned by canonical compiler registration. */
  readonly runtimeOperationId?: string;
  readonly audience: string;
  /** Optional bounded row retirement; never table/snapshot completion. */
  readonly retirement?: { readonly policy: 'source-row-after-correspondence/v1' };
  /** Original text occurrence columns. Held history is never delivery permission. */
  readonly fact?: {
    readonly eventId: string;
    readonly idColumn: string;
    readonly recordedAtColumn: string;
    readonly bodyColumn: string;
    readonly bodyFormat: 'text/v1' | 'postgres-jsonb-text/v1';
    readonly publicationDisposition: 'withheld/v1';
  };
  readonly source: {
    readonly key: string;
    readonly digest: string;
    readonly schema: string;
    readonly table: string;
    readonly identityColumn: string;
    readonly identity: string;
    /** Exact PostgreSQL JSONB text: UTC/hex/ISO interval/round-trip floats; no JS coercion. */
    readonly rowDigestFormat: 'postgres-jsonb-text/v1';
    readonly rowDigest: string;
  };
}

/** Preview interoperability for the exact compiled table universe and row participants. */
export interface ApplicationPostgresMigrationCoverage {
  readonly schemaVersion: 'archimancy.postgresMigrationCoverage/v1alpha1';
  readonly key: string;
  readonly tables: readonly {
    readonly schema: string;
    readonly table: string;
    readonly identityColumn: string;
    readonly retirement?: {
      readonly policy: 'source-table-after-snapshot-correspondence/v1';
      readonly ownerRole: string;
      readonly schemaDigest: string;
    };
  }[];
  /** Compiler-derived current model tables, never private-carrier selections. */
  readonly nativeTables?: readonly { readonly schema: string; readonly table: string }[];
  readonly participants: readonly ApplicationPostgresMigrationPhase[];
}
