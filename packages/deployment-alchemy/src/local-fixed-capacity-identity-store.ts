import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { createHash } from 'node:crypto';
import type { FixedBackingAllocation, FixedBackingIdentity } from './local-fixed-capacity-custody.js';
import type { ApplicationAlchemyBorrowedOperationalLease } from './operational-lease.js';

export type FixedCapacityIdentityLease = Pick<ApplicationAlchemyBorrowedOperationalLease,
  'epoch' | 'assertCurrent' | 'readRecord' | 'commitRecord'>;

const apiVersion = 'archimancy.localFixedCapacityIdentity/v1alpha1';
const fields = ['bindingId', 'imagePath', 'mountPath', 'capacityBytes', 'deletion',
  'directoryIdentity', 'fileIdentity', 'imageUUID'];

/**
 * Private provider custody, independent of Alchemy's deliberately discarded
 * retained resource row. A receipt never grants a mount or resolves a pending
 * operation: the image provider still re-proves the signed physical manifest.
 */
export function applicationLocalFixedCapacityIdentityStore(lease: FixedCapacityIdentityLease) {
  const key = (allocation: FixedBackingAllocation) => 'native-fixed-backing/identity-v1/'
    + createHash('sha256').update(allocation.bindingId).digest('hex');
  const capture = (value: unknown, allocation: FixedBackingAllocation): FixedBackingIdentity => {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== fields.length || fields.some(field => !Object.hasOwn(value, field))) {
      throw new Error('LOCAL_FIXED_BACKING_RETAINED_RECORD_INVALID');
    }
    for (const field of ['bindingId', 'imagePath', 'mountPath', 'capacityBytes', 'deletion']) {
      if (Reflect.get(value, field) !== Reflect.get(allocation, field)) {
        throw new Error('LOCAL_FIXED_BACKING_RETAINED_DECLARATION_CHANGED');
      }
    }
    const directoryIdentity: unknown = Reflect.get(value, 'directoryIdentity');
    const fileIdentity: unknown = Reflect.get(value, 'fileIdentity');
    const imageUUID: unknown = Reflect.get(value, 'imageUUID');
    if (typeof directoryIdentity !== 'string' || !/^[0-9]+:[0-9]+$/u.test(directoryIdentity)
      || typeof fileIdentity !== 'string' || !/^[0-9]+:[0-9]+$/u.test(fileIdentity)
      || typeof imageUUID !== 'string' || !/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/u.test(imageUUID)) {
      throw new Error('LOCAL_FIXED_BACKING_RETAINED_RECORD_INVALID');
    }
    return Object.freeze({ ...allocation, directoryIdentity, fileIdentity, imageUUID });
  };
  const read = async (allocation: FixedBackingAllocation) => {
    await lease.assertCurrent();
    const stored = await lease.readRecord(key(allocation));
    await lease.assertCurrent();
    if (!stored) return undefined;
    const value = stored.value;
    if (stored.revision !== 1 || !value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== 3 || !Object.hasOwn(value, 'apiVersion')
      || !Object.hasOwn(value, 'createdEpoch') || !Object.hasOwn(value, 'identity')
      || Reflect.get(value, 'apiVersion') !== apiVersion) {
      throw new Error('LOCAL_FIXED_BACKING_RETAINED_RECORD_INVALID');
    }
    const epoch: unknown = Reflect.get(value, 'createdEpoch');
    if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1 || epoch > lease.epoch) {
      throw new Error('LOCAL_FIXED_BACKING_RETAINED_RECORD_INVALID');
    }
    return capture(Reflect.get(value, 'identity'), allocation);
  };
  return Object.freeze({
    read,
    async reference(allocation: FixedBackingAllocation) {
      await lease.assertCurrent();
      const first = await lease.readRecord(key(allocation));
      if (!first || !await read(allocation)) throw new Error('LOCAL_FIXED_BACKING_RETAINED_RECORD_INVALID');
      const checked = await lease.readRecord(key(allocation));
      if (!checked || first.revision !== checked.revision
        || digestApplicationDeploymentValue(first.value) !== digestApplicationDeploymentValue(checked.value)) {
        throw new Error('LOCAL_FIXED_BACKING_RETAINED_IDENTITY_CHANGED');
      }
      await lease.assertCurrent();
      return Object.freeze({ key: key(allocation), revision: checked.revision, digest: digestApplicationDeploymentValue(checked.value) });
    },
    async persist(allocation: FixedBackingAllocation, identity: FixedBackingIdentity): Promise<void> {
      const captured = capture(identity, allocation);
      const existing = await read(allocation);
      if (existing) {
        if (fields.some(field => Reflect.get(existing, field) !== Reflect.get(captured, field))) {
          throw new Error('LOCAL_FIXED_BACKING_RETAINED_IDENTITY_CHANGED');
        }
        return;
      }
      await lease.assertCurrent();
      const revision = await lease.commitRecord({ key: key(allocation), expectedRevision: 0,
        value: { apiVersion, createdEpoch: lease.epoch, identity: captured } });
      if (revision !== 1) throw new Error('LOCAL_FIXED_BACKING_RETAINED_RECORD_INVALID');
      await lease.assertCurrent();
    },
  });
}
