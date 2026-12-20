import { ApplicationEventLogRefusalError } from './event-log-refusal.js';
import type { ApplicationEventLogAdapterLoader } from './event-log-runtime.js';

function noClusterTransport(): never {
  throw new ApplicationEventLogRefusalError('archimancy-eventlog-binding-invalid',
    'A satellite has no cluster event-log transport: its events leave through the satellite outbox.');
}

/**
 * The default event-log transports under the `archimancy-satellite` export
 * condition: a satellite carries no NATS or Kinesis client, so a direct
 * cluster publish fails here.
 */
export const defaultApplicationEventLogAdapters: ApplicationEventLogAdapterLoader = {
  async nats() { return noClusterTransport(); },
  async kinesis() { return noClusterTransport(); },
};
