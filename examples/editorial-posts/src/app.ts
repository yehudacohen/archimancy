import { app } from '@archimancy/archimancy';

export const namespace = 'editorial-posts-system';
export const application = app('editorial-posts', { namespace });
export const workflow = application.workflow;
