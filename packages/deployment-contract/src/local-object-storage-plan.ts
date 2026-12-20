import type { ApplicationLocalFixedCapacityBacking } from './local-fixed-capacity-plan.js';
/** @experimental Portable exact API allocation; private credential bytes never enter the plan. */
export interface ApplicationLocalObjectStorageAllocation {
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly context: string;
  readonly image: string;
  readonly containerName: string;
  readonly volumeName: string;
  readonly port: number;
  readonly artifactDirectory: string;
  readonly fixedCapacityBacking?: ApplicationLocalFixedCapacityBacking;
}

/** @internal Reuses the maintained local-s3 implementation's exact image (SeaweedFS 4.54, resolved 2026-11-19). */
export const localSeaweedFsImage = 'docker.io/chrislusf/seaweedfs@sha256:4b42c212543a0acd4c0e675215ecdcaf62a186ef98def76c7e12701871222d15';

