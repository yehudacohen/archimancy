// typecast-file-boundary: Binary Avro OCF headers and Iceberg v2 manifest records are validated at this boundary during decode.
import { createHash } from 'node:crypto';
import type {
  ApplicationIcebergDataFileSpec,
  IcebergTableSchema,
} from './application-lakehouse-iceberg.js';

const AVRO_OCF_MAGIC = Uint8Array.from([0x4f, 0x62, 0x6a, 0x01]); // "Obj\x01"

export type IcebergManifestEntryStatus = 0 | 1 | 2; // 0 = EXISTING, 1 = ADDED, 2 = DELETED

export interface IcebergManifestEntryRecord {
  readonly status: IcebergManifestEntryStatus;
  readonly snapshotId: number | bigint;
  readonly sequenceNumber: number;
  readonly fileSequenceNumber: number;
  readonly dataFile: ApplicationIcebergDataFileSpec;
}

export interface IcebergManifestListEntryRecord {
  readonly manifestPath: string;
  readonly manifestLength: number;
  readonly partitionSpecId: number;
  readonly content: 0 | 1;
  readonly sequenceNumber: number;
  readonly minSequenceNumber: number;
  readonly addedSnapshotId: number | bigint;
  readonly addedFilesCount: number;
  readonly existingFilesCount: number;
  readonly deletedFilesCount: number;
  readonly addedRowsCount: number;
  readonly existingRowsCount: number;
  readonly deletedRowsCount: number;
}

export interface DecodedAvroContainerFile {
  readonly metadata: Readonly<Record<string, Uint8Array>>;
  readonly syncMarker: Uint8Array;
  readonly blocks: readonly { readonly objectCount: number; readonly bytes: Uint8Array }[];
}

interface ArchimancyManifestFileMeta {
  readonly digest: `sha256:${string}`;
  readonly partition?: Readonly<Record<string, string>>;
}

const ICEBERG_V2_MANIFEST_LIST_AVRO_SCHEMA = {
  type: 'record',
  name: 'manifest_file',
  fields: [
    { name: 'manifest_path', type: 'string', 'field-id': 500 },
    { name: 'manifest_length', type: 'long', 'field-id': 501 },
    { name: 'partition_spec_id', type: 'int', 'field-id': 502 },
    { name: 'content', type: 'int', 'field-id': 517 },
    { name: 'sequence_number', type: 'long', 'field-id': 515 },
    { name: 'min_sequence_number', type: 'long', 'field-id': 516 },
    { name: 'added_snapshot_id', type: 'long', 'field-id': 503 },
    { name: 'added_files_count', type: 'int', 'field-id': 504 },
    { name: 'existing_files_count', type: 'int', 'field-id': 505 },
    { name: 'deleted_files_count', type: 'int', 'field-id': 506 },
    { name: 'added_rows_count', type: 'long', 'field-id': 512 },
    { name: 'existing_rows_count', type: 'long', 'field-id': 513 },
    { name: 'deleted_rows_count', type: 'long', 'field-id': 514 },
    {
      name: 'partitions',
      type: [
        'null',
        {
          type: 'array',
          'element-id': 508,
          items: {
            type: 'record',
            name: 'r508',
            fields: [
              { name: 'contains_null', type: 'boolean', 'field-id': 509 },
              { name: 'contains_nan', type: ['null', 'boolean'], default: null, 'field-id': 518 },
              { name: 'lower_bound', type: ['null', 'bytes'], default: null, 'field-id': 510 },
              { name: 'upper_bound', type: ['null', 'bytes'], default: null, 'field-id': 511 },
            ],
          },
        },
      ],
      default: null,
      'field-id': 507,
    },
  ],
} as const;

const ICEBERG_V2_MANIFEST_AVRO_SCHEMA = {
  type: 'record',
  name: 'manifest_entry',
  fields: [
    { name: 'status', type: 'int', 'field-id': 0 },
    { name: 'snapshot_id', type: ['null', 'long'], default: null, 'field-id': 1 },
    { name: 'sequence_number', type: ['null', 'long'], default: null, 'field-id': 3 },
    { name: 'file_sequence_number', type: ['null', 'long'], default: null, 'field-id': 4 },
    {
      name: 'data_file',
      type: {
        type: 'record',
        name: 'r2',
        fields: [
          { name: 'content', type: 'int', 'field-id': 134 },
          { name: 'file_path', type: 'string', 'field-id': 100 },
          { name: 'file_format', type: 'string', 'field-id': 101 },
          {
            name: 'partition',
            type: { type: 'record', name: 'r102', fields: [] },
            'field-id': 102,
          },
          { name: 'record_count', type: 'long', 'field-id': 103 },
          { name: 'file_size_in_bytes', type: 'long', 'field-id': 104 },
          {
            name: 'column_sizes',
            type: [
              'null',
              {
                type: 'array',
                logicalType: 'map',
                items: {
                  type: 'record',
                  name: 'k117_v118',
                  fields: [
                    { name: 'key', type: 'int', 'field-id': 117 },
                    { name: 'value', type: 'long', 'field-id': 118 },
                  ],
                },
              },
            ],
            default: null,
            'field-id': 108,
          },
          {
            name: 'value_counts',
            type: [
              'null',
              {
                type: 'array',
                logicalType: 'map',
                items: {
                  type: 'record',
                  name: 'k119_v120',
                  fields: [
                    { name: 'key', type: 'int', 'field-id': 119 },
                    { name: 'value', type: 'long', 'field-id': 120 },
                  ],
                },
              },
            ],
            default: null,
            'field-id': 109,
          },
          {
            name: 'null_value_counts',
            type: [
              'null',
              {
                type: 'array',
                logicalType: 'map',
                items: {
                  type: 'record',
                  name: 'k121_v122',
                  fields: [
                    { name: 'key', type: 'int', 'field-id': 121 },
                    { name: 'value', type: 'long', 'field-id': 122 },
                  ],
                },
              },
            ],
            default: null,
            'field-id': 110,
          },
          {
            name: 'lower_bounds',
            type: [
              'null',
              {
                type: 'array',
                logicalType: 'map',
                items: {
                  type: 'record',
                  name: 'k126_v127',
                  fields: [
                    { name: 'key', type: 'int', 'field-id': 126 },
                    { name: 'value', type: 'bytes', 'field-id': 127 },
                  ],
                },
              },
            ],
            default: null,
            'field-id': 125,
          },
          {
            name: 'upper_bounds',
            type: [
              'null',
              {
                type: 'array',
                logicalType: 'map',
                items: {
                  type: 'record',
                  name: 'k129_v130',
                  fields: [
                    { name: 'key', type: 'int', 'field-id': 129 },
                    { name: 'value', type: 'bytes', 'field-id': 130 },
                  ],
                },
              },
            ],
            default: null,
            'field-id': 128,
          },
          { name: 'key_metadata', type: ['null', 'bytes'], default: null, 'field-id': 131 },
          {
            name: 'split_offsets',
            type: ['null', { type: 'array', 'element-id': 133, items: 'long' }],
            default: null,
            'field-id': 132,
          },
          { name: 'sort_order_id', type: ['null', 'int'], default: null, 'field-id': 140 },
        ],
      },
      'field-id': 2,
    },
  ],
} as const;

class AvroBinaryWriter {
  readonly #chunks: Uint8Array[] = [];

  writeRaw(bytes: Uint8Array): void {
    if (bytes.byteLength > 0) this.#chunks.push(bytes);
  }

  writeByte(value: number): void {
    this.#chunks.push(Uint8Array.from([value & 0xff]));
  }

  writeLong(value: number | bigint): void {
    const big = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
    let zigzag = (big << 1n) ^ (big >> 63n);
    const out: number[] = [];
    while ((zigzag & ~0x7fn) !== 0n) {
      out.push(Number((zigzag & 0x7fn) | 0x80n));
      zigzag >>= 7n;
    }
    out.push(Number(zigzag & 0x7fn));
    this.#chunks.push(Uint8Array.from(out));
  }

  writeInt(value: number): void {
    this.writeLong(BigInt(value | 0));
  }

  writeBytes(bytes: Uint8Array): void {
    this.writeLong(bytes.byteLength);
    this.writeRaw(bytes);
  }

  writeString(value: string): void {
    this.writeBytes(Buffer.from(value, 'utf8'));
  }

  writeNullableLong(value: number | bigint | null | undefined): void {
    if (value === null || value === undefined) {
      this.writeLong(0);
    } else {
      this.writeLong(1);
      this.writeLong(value);
    }
  }

  writeNullBranch(): void {
    this.writeLong(0);
  }

  toUint8Array(): Uint8Array {
    const total = this.#chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of this.#chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }
}

class AvroBinaryReader {
  readonly #bytes: Uint8Array;
  #offset = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }

  get offset(): number {
    return this.#offset;
  }

  get remaining(): number {
    return this.#bytes.byteLength - this.#offset;
  }

  readRaw(length: number): Uint8Array {
    if (length < 0 || this.#offset + length > this.#bytes.byteLength) {
      throw new Error('Unexpected end of Avro binary stream.');
    }
    const slice = this.#bytes.subarray(this.#offset, this.#offset + length);
    this.#offset += length;
    return slice;
  }

  readLong(): bigint {
    let shift = 0n;
    let unsigned = 0n;
    while (true) {
      if (this.#offset >= this.#bytes.byteLength) {
        throw new Error('Unexpected end of Avro varint.');
      }
      const rawByte = this.#bytes[this.#offset];
      if (rawByte === undefined) {
        throw new Error('Unexpected end of Avro varint.');
      }
      const byte = BigInt(rawByte);
      this.#offset += 1;
      unsigned |= (byte & 0x7fn) << shift;
      if ((byte & 0x80n) === 0n) break;
      shift += 7n;
      if (shift > 70n) throw new Error('Avro varint exceeds 64-bit bounds.');
    }
    return (unsigned >> 1n) ^ -(unsigned & 1n);
  }

  readSafeNumber(): number {
    const value = this.readLong();
    if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(`Avro integer ${value.toString()} exceeds safe JS integer bounds.`);
    }
    return Number(value);
  }

  readSnapshotId(): number | bigint {
    const value = this.readLong();
    if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(value);
    }
    return value;
  }

  readNullableSnapshotId(): number | bigint | undefined {
    const branch = this.readSafeNumber();
    if (branch === 0) return undefined;
    if (branch === 1) return this.readSnapshotId();
    throw new Error(`Unexpected Avro union branch ${branch}.`);
  }

  readBytes(): Uint8Array {
    const length = this.readSafeNumber();
    return this.readRaw(length);
  }

  readString(): string {
    return Buffer.from(this.readBytes()).toString('utf8');
  }

  readNullableNumber(): number | undefined {
    const branch = this.readSafeNumber();
    if (branch === 0) return undefined;
    if (branch === 1) return this.readSafeNumber();
    throw new Error(`Unexpected Avro union branch ${branch}.`);
  }

  skipNullableField(skipValue: () => void): void {
    const branch = this.readSafeNumber();
    if (branch === 0) return;
    if (branch === 1) {
      skipValue();
      return;
    }
    throw new Error(`Unexpected Avro union branch ${branch}.`);
  }

  skipArray(skipItem: () => void): void {
    while (true) {
      let count = this.readSafeNumber();
      if (count === 0) return;
      if (count < 0) {
        count = -count;
        this.readSafeNumber(); // byte-size prefix for negative block count
      }
      for (let i = 0; i < count; i += 1) skipItem();
    }
  }
}

export function encodeAvroContainerFile(
  schema: Readonly<Record<string, unknown>>,
  metadataEntries: Readonly<Record<string, string>>,
  encodedRecords: readonly Uint8Array[],
): Uint8Array {
  const metadata: Record<string, Uint8Array> = {
    'avro.schema': Buffer.from(JSON.stringify(schema), 'utf8'),
    'avro.codec': Buffer.from('null', 'utf8'),
  };
  for (const [key, value] of Object.entries(metadataEntries).sort(([left], [right]) => left.localeCompare(right))) {
    metadata[key] = Buffer.from(value, 'utf8');
  }

  const headerWriter = new AvroBinaryWriter();
  headerWriter.writeRaw(AVRO_OCF_MAGIC);
  const pairs = Object.entries(metadata);
  if (pairs.length > 0) {
    headerWriter.writeLong(pairs.length);
    for (const [key, value] of pairs) {
      headerWriter.writeString(key);
      headerWriter.writeBytes(value);
    }
  }
  headerWriter.writeLong(0); // end of metadata map
  const headerWithoutSync = headerWriter.toUint8Array();

  const blockWriter = new AvroBinaryWriter();
  for (const record of encodedRecords) blockWriter.writeRaw(record);
  const blockPayload = blockWriter.toUint8Array();

  const syncHash = createHash('sha256').update(headerWithoutSync).update(blockPayload).digest();
  const syncMarker = Uint8Array.from(syncHash.subarray(0, 16));

  const fileWriter = new AvroBinaryWriter();
  fileWriter.writeRaw(headerWithoutSync);
  fileWriter.writeRaw(syncMarker);
  if (encodedRecords.length > 0) {
    fileWriter.writeLong(encodedRecords.length);
    fileWriter.writeLong(blockPayload.byteLength);
    fileWriter.writeRaw(blockPayload);
    fileWriter.writeRaw(syncMarker);
  }
  return fileWriter.toUint8Array();
}

export function decodeAvroContainerFile(bytes: Uint8Array): DecodedAvroContainerFile {
  const reader = new AvroBinaryReader(bytes);
  const magic = reader.readRaw(4);
  for (let i = 0; i < 4; i += 1) {
    if (magic[i] !== AVRO_OCF_MAGIC[i]) {
      throw new Error('Invalid Avro Object Container File magic header.');
    }
  }
  const metadata: Record<string, Uint8Array> = {};
  while (true) {
    let count = reader.readSafeNumber();
    if (count === 0) break;
    if (count < 0) {
      count = -count;
      reader.readSafeNumber();
    }
    for (let i = 0; i < count; i += 1) {
      const key = reader.readString();
      metadata[key] = Uint8Array.from(reader.readBytes());
    }
  }
  const codecBytes = metadata['avro.codec'];
  const codec = codecBytes ? Buffer.from(codecBytes).toString('utf8') : 'null';
  if (codec !== 'null') {
    throw new Error(`Unsupported Avro codec ${JSON.stringify(codec)}; expected "null".`);
  }
  const syncMarker = Uint8Array.from(reader.readRaw(16));
  const blocks: Array<{ readonly objectCount: number; readonly bytes: Uint8Array }> = [];
  while (reader.remaining > 0) {
    const objectCount = reader.readSafeNumber();
    const blockByteLength = reader.readSafeNumber();
    const blockBytes = Uint8Array.from(reader.readRaw(blockByteLength));
    const trailingSync = reader.readRaw(16);
    for (let i = 0; i < 16; i += 1) {
      if (trailingSync[i] !== syncMarker[i]) {
        throw new Error('Avro Object Container File sync marker mismatch.');
      }
    }
    blocks.push({ objectCount, bytes: blockBytes });
  }
  return { metadata, syncMarker, blocks };
}

/**
 * Encodes an Apache Iceberg v2 manifest file (`.avro`) containing `manifest_entry`
 * records for every data file in the manifest.
 */
export function encodeIcebergV2ManifestAvro(options: {
  readonly schema: IcebergTableSchema;
  readonly entries: readonly IcebergManifestEntryRecord[];
}): Uint8Array {
  const fileMeta: Record<string, ArchimancyManifestFileMeta> = {};
  const encodedRecords = options.entries.map((entry) => {
    fileMeta[entry.dataFile.filePath] = {
      digest: entry.dataFile.digest,
      ...(entry.dataFile.partition ? { partition: entry.dataFile.partition } : {}),
    };
    const writer = new AvroBinaryWriter();
    writer.writeInt(entry.status);
    writer.writeNullableLong(entry.snapshotId);
    writer.writeNullableLong(entry.sequenceNumber);
    writer.writeNullableLong(entry.fileSequenceNumber);
    // data_file (r2)
    writer.writeInt(0); // content: 0 = DATA
    writer.writeString(entry.dataFile.filePath);
    writer.writeString(entry.dataFile.fileFormat.toUpperCase());
    // partition (r102: empty record = 0 bytes)
    writer.writeLong(entry.dataFile.recordCount);
    writer.writeLong(entry.dataFile.fileSizeInBytes);
    // Optional stats/metadata fields (all null branch 0)
    writer.writeNullBranch(); // column_sizes
    writer.writeNullBranch(); // value_counts
    writer.writeNullBranch(); // null_value_counts
    writer.writeNullBranch(); // lower_bounds
    writer.writeNullBranch(); // upper_bounds
    writer.writeNullBranch(); // key_metadata
    writer.writeNullBranch(); // split_offsets
    writer.writeNullBranch(); // sort_order_id
    return writer.toUint8Array();
  });

  return encodeAvroContainerFile(
    ICEBERG_V2_MANIFEST_AVRO_SCHEMA,
    {
      'format-version': '2',
      content: 'data',
      schema: JSON.stringify(options.schema),
      'schema-id': String(options.schema['schema-id']),
      'partition-spec': '[]',
      'partition-spec-id': '0',
      'archimancy.fileMeta': JSON.stringify(fileMeta),
    },
    encodedRecords,
  );
}

/**
 * Decodes an Apache Iceberg v2 manifest file (`.avro`) into its `manifest_entry`
 * records, restoring file digests and logical partition metadata when present.
 */
export function decodeIcebergV2ManifestAvro(bytes: Uint8Array): readonly IcebergManifestEntryRecord[] {
  const container = decodeAvroContainerFile(bytes);
  const rawMeta = container.metadata['archimancy.fileMeta'];
  const fileMeta = rawMeta
    ? (JSON.parse(Buffer.from(rawMeta).toString('utf8')) as Readonly<Record<string, ArchimancyManifestFileMeta>>)
    : {};
  const entries: IcebergManifestEntryRecord[] = [];
  for (const block of container.blocks) {
    const reader = new AvroBinaryReader(block.bytes);
    for (let i = 0; i < block.objectCount; i += 1) {
      const rawStatus = reader.readSafeNumber();
      if (rawStatus !== 0 && rawStatus !== 1 && rawStatus !== 2) {
        throw new Error(`Invalid Iceberg manifest entry status ${rawStatus}.`);
      }
      const snapshotId = reader.readNullableSnapshotId() ?? 0;
      const sequenceNumber = reader.readNullableNumber() ?? 0;
      const fileSequenceNumber = reader.readNullableNumber() ?? 0;
      const content = reader.readSafeNumber();
      const filePath = reader.readString();
      const fileFormat = reader.readString().toLowerCase();
      const recordCount = reader.readSafeNumber();
      const fileSizeInBytes = reader.readSafeNumber();
      // Skip optional stats fields
      reader.skipNullableField(() => reader.skipArray(() => { reader.readSafeNumber(); reader.readLong(); })); // column_sizes
      reader.skipNullableField(() => reader.skipArray(() => { reader.readSafeNumber(); reader.readLong(); })); // value_counts
      reader.skipNullableField(() => reader.skipArray(() => { reader.readSafeNumber(); reader.readLong(); })); // null_value_counts
      reader.skipNullableField(() => reader.skipArray(() => { reader.readSafeNumber(); reader.readBytes(); })); // lower_bounds
      reader.skipNullableField(() => reader.skipArray(() => { reader.readSafeNumber(); reader.readBytes(); })); // upper_bounds
      reader.skipNullableField(() => { reader.readBytes(); }); // key_metadata
      reader.skipNullableField(() => reader.skipArray(() => { reader.readLong(); })); // split_offsets
      reader.skipNullableField(() => { reader.readSafeNumber(); }); // sort_order_id
      if (content !== 0) continue;
      if (fileFormat !== 'parquet') {
        throw new Error(`Unsupported Iceberg data file format ${JSON.stringify(fileFormat)}.`);
      }
      const meta = fileMeta[filePath];
      const digest: `sha256:${string}` = meta?.digest
        ?? (`sha256:${createHash('sha256').update(filePath, 'utf8').digest('hex')}` as const);
      entries.push({
        status: rawStatus,
        snapshotId,
        sequenceNumber,
        fileSequenceNumber,
        dataFile: Object.freeze({
          filePath,
          fileFormat: 'parquet' as const,
          recordCount,
          fileSizeInBytes,
          digest,
          ...(meta?.partition ? { partition: meta.partition } : {}),
        }),
      });
    }
  }
  return entries;
}

/**
 * Encodes an Apache Iceberg v2 manifest-list file (`.avro`) pointing to one or
 * more Iceberg v2 manifest files for a snapshot.
 */
export function encodeIcebergV2ManifestListAvro(options: {
  readonly snapshotId: number | bigint;
  readonly parentSnapshotId?: number | bigint;
  readonly sequenceNumber: number;
  readonly manifests: readonly IcebergManifestListEntryRecord[];
}): Uint8Array {
  const encodedRecords = options.manifests.map((manifest) => {
    const writer = new AvroBinaryWriter();
    writer.writeString(manifest.manifestPath);
    writer.writeLong(manifest.manifestLength);
    writer.writeInt(manifest.partitionSpecId);
    writer.writeInt(manifest.content);
    writer.writeLong(manifest.sequenceNumber);
    writer.writeLong(manifest.minSequenceNumber);
    writer.writeLong(manifest.addedSnapshotId);
    writer.writeInt(manifest.addedFilesCount);
    writer.writeInt(manifest.existingFilesCount);
    writer.writeInt(manifest.deletedFilesCount);
    writer.writeLong(manifest.addedRowsCount);
    writer.writeLong(manifest.existingRowsCount);
    writer.writeLong(manifest.deletedRowsCount);
    writer.writeNullBranch(); // partitions (unpartitioned spec)
    return writer.toUint8Array();
  });

  return encodeAvroContainerFile(
    ICEBERG_V2_MANIFEST_LIST_AVRO_SCHEMA,
    {
      'format-version': '2',
      'snapshot-id': String(options.snapshotId),
      'parent-snapshot-id': options.parentSnapshotId !== undefined ? String(options.parentSnapshotId) : 'null',
      'sequence-number': String(options.sequenceNumber),
    },
    encodedRecords,
  );
}

/**
 * Decodes an Apache Iceberg v2 manifest-list file (`.avro`) into its referenced
 * `manifest_file` records.
 */
export function decodeIcebergV2ManifestListAvro(bytes: Uint8Array): readonly IcebergManifestListEntryRecord[] {
  const container = decodeAvroContainerFile(bytes);
  const manifests: IcebergManifestListEntryRecord[] = [];
  for (const block of container.blocks) {
    const reader = new AvroBinaryReader(block.bytes);
    for (let i = 0; i < block.objectCount; i += 1) {
      const manifestPath = reader.readString();
      const manifestLength = reader.readSafeNumber();
      const partitionSpecId = reader.readSafeNumber();
      const rawContent = reader.readSafeNumber();
      if (rawContent !== 0 && rawContent !== 1) {
        throw new Error(`Invalid Iceberg manifest content type ${rawContent}.`);
      }
      const sequenceNumber = reader.readSafeNumber();
      const minSequenceNumber = reader.readSafeNumber();
      const addedSnapshotId = reader.readSnapshotId();
      const addedFilesCount = reader.readSafeNumber();
      const existingFilesCount = reader.readSafeNumber();
      const deletedFilesCount = reader.readSafeNumber();
      const addedRowsCount = reader.readSafeNumber();
      const existingRowsCount = reader.readSafeNumber();
      const deletedRowsCount = reader.readSafeNumber();
      reader.skipNullableField(() => reader.skipArray(() => {
        reader.readRaw(1); // contains_null boolean
        reader.skipNullableField(() => { reader.readRaw(1); }); // contains_nan
        reader.skipNullableField(() => { reader.readBytes(); }); // lower_bound
        reader.skipNullableField(() => { reader.readBytes(); }); // upper_bound
      }));
      manifests.push({
        manifestPath,
        manifestLength,
        partitionSpecId,
        content: rawContent,
        sequenceNumber,
        minSequenceNumber,
        addedSnapshotId,
        addedFilesCount,
        existingFilesCount,
        deletedFilesCount,
        addedRowsCount,
        existingRowsCount,
        deletedRowsCount,
      });
    }
  }
  return manifests;
}
