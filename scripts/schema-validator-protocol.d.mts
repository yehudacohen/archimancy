/** Maintainer-only data observation; never a runtime execution capability. */
export interface SchemaValidatorProtocolIdentity {
  readonly marker: string;
  readonly observedMarker: string;
  readonly digest: string;
  readonly inputs: readonly {
    readonly path: string;
    readonly sha256: string;
    readonly mode: 'protocol-literal-masked' | 'exact-bytes';
  }[];
}
export function schemaValidatorProtocolIdentity(root?: string, sourceInputs?: { bytes(path: string): Buffer }): Promise<SchemaValidatorProtocolIdentity>;
export function assertSchemaValidatorProtocol(root?: string, sourceInputs?: { bytes(path: string): Buffer }): Promise<SchemaValidatorProtocolIdentity>;
export function updateSchemaValidatorProtocol(root?: string): Promise<SchemaValidatorProtocolIdentity>;
