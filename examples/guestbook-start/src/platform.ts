import { readApplicationEksProductBindings } from '@archimancy/deployment-contract';

export const platformBindings = readApplicationEksProductBindings(process.env.ARCHIMANCY_PLATFORM_BINDINGS);
