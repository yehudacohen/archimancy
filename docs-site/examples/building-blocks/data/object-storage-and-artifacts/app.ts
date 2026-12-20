import { app, ObjectStorage } from '@archimancy/archimancy';

export const application = app('support-inbox', { namespace: 'support-inbox' });

// The object storage the program needs, by name. Each environment provides the real one.
export const AttachmentStorage = ObjectStorage.named('attachments');
