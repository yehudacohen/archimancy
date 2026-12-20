import type { ApplicationEventLogAdapterLoader } from './event-log-runtime.js';

/**
 * The default event-log transports: NATS JetStream and Kinesis, each loaded
 * only when the environment selects it. A build that selects the
 * `archimancy-satellite` export condition resolves
 * event-log-transports-satellite.ts in its place.
 */
export const defaultApplicationEventLogAdapters: ApplicationEventLogAdapterLoader = {
  async nats(options) {
    // static-import-exception: runtime-selected event providers stay tree-shakeable and do not force both transport SDKs into every application.
    const { createJetStreamEventLog } = await import('@archimancy/runtime-nats/event-log');
    return createJetStreamEventLog(options);
  },
  async kinesis(options) {
    // static-import-exception: runtime-selected event providers stay tree-shakeable and do not force both transport SDKs into every application.
    const { createKinesisEventLog } = await import('@archimancy/runtime-aws/kinesis');
    return createKinesisEventLog(options);
  },
};
