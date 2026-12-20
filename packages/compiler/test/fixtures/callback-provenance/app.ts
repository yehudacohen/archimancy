import { IdentityProvider } from '@archimancy/archimancy';
import { authenticateRequest } from './identity';

export const identity = IdentityProvider.from(authenticateRequest);
