/** Public detector-only entry. The caller's existing API controller owns every
 * accepted update and shutdown; importing this entry starts no command. */
export { type LocalDevelopmentWatcherOptions, startLocalDevelopmentWatcher } from './local-development-watcher.js';
