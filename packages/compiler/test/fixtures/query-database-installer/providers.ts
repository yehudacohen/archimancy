import { agenticProfilesWith } from '@archimancy/start-agentic';
import { application } from './app';

export const providers = application.include(agenticProfilesWith({
  migrations: { path: './migrations' },
}));
export const { database, objects } = providers;
