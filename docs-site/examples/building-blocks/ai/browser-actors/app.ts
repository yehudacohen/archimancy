import { app } from '@archimancy/archimancy';
import { BrowserEgress, BrowserEngines, ProcessActorRuntime } from '@archimancy/browser';

export const application = app('support-inbox', { namespace: 'support-inbox' });

// What the browser needs, by name. Each environment provides the real host, engines and gateway.
export const ReproHost = ProcessActorRuntime.named('repro');
export const ReproEngines = BrowserEngines.named('repro');
export const ReproEgress = BrowserEgress.named('repro');
