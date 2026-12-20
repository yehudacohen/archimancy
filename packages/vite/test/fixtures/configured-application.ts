import { config, ContainerRegistry } from '@archimancy/archimancy';
import { app } from './application';

app.profile('configured', profile => profile.provide(ContainerRegistry, ContainerRegistry.oci({
  endpoint: ContainerRegistry.origin(config.env('VITE_FIXTURE_REGISTRY_ORIGIN')),
})));

export { app, GuestBookEntry, CreateEntry, PublishedEntries } from './application';
