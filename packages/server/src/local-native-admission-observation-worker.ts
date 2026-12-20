import { parentPort, workerData } from 'node:worker_threads';
import { createLocalNativeAdmissionObservationWriter } from './local-native-admission-observation-writer.js';

// Fixed supplier entry; private root is supplied by the owning API, never a
// message/app field. No compiler or operation authority is accepted here.
const port = parentPort;
if (!port || !workerData || typeof workerData.privateArtifactRoot !== 'string' || (workerData.purpose !== 'admission' && workerData.purpose !== 'update') || Object.keys(workerData).sort().join(',') !== 'bootCompletion,privateArtifactRoot,purpose' || !(workerData.bootCompletion instanceof SharedArrayBuffer) || workerData.bootCompletion.byteLength !== Int32Array.BYTES_PER_ELEMENT) throw new Error('DIAGNOSTIC_WORKER_INPUT_INVALID');
const sink = await createLocalNativeAdmissionObservationWriter(workerData.privateArtifactRoot, workerData.purpose);
let previous = '', stopped = false;
const status = () => {
  const next = sink.status(), encoded = JSON.stringify(next);
  if (encoded !== previous) { previous = encoded; port.postMessage({ kind: 'status', status: next }); }
};
Atomics.store(new Int32Array(workerData.bootCompletion), 0, 1);
port.postMessage({ kind: 'ready', status: sink.status() });
const timer = setInterval(status, 25);
port.on('message', async (message: unknown) => {
  if (stopped) return;
  try {
    if (!message || typeof message !== 'object') throw new Error('DIAGNOSTIC_PACKET_INVALID');
    const kind: unknown = Reflect.get(message, 'kind');
    if (kind === 'capture') {
      const sequence: unknown = Reflect.get(message, 'sequence'), text: unknown = Reflect.get(message, 'text');
      if (Object.keys(message).sort().join(',') !== 'kind,sequence,text' || typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1
        || typeof text !== 'string' || Buffer.byteLength(text) > 128 * 1024) throw new Error('DIAGNOSTIC_PACKET_INVALID');
      const packet: unknown = JSON.parse(text);
      if (!packet || typeof packet !== 'object' || Object.keys(packet).sort().join(',') !== 'apiVersion,observation,sequence'
        || Reflect.get(packet, 'sequence') !== sequence || Reflect.get(packet, 'apiVersion') !== 'archimancy.localNativeAdmissionObservation/v1alpha1') throw new Error('DIAGNOSTIC_PACKET_INVALID');
      sink.capture(Reflect.get(packet, 'observation'), sequence);
      port.postMessage({ kind: 'captured', sequence, status: sink.status() });
    } else if (kind === 'close' && Object.keys(message).join(',') === 'kind') {
      stopped = true; clearInterval(timer);
      port.postMessage({ kind: 'closed', status: await sink.close() });
      // Explicit thread exit also closes Bun's Worker after owned file close.
      process.exit(0);
    } else throw new Error('DIAGNOSTIC_PACKET_INVALID');
  } catch {
    stopped = true; clearInterval(timer); await sink.close();
    port.postMessage({ kind: 'closed', status: { ...sink.status(), state: 'unavailable', reason: 'io-failure', flushed: false } }); process.exit(0);
  }
});
