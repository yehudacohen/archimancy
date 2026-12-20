// Neutral fixture support: the provider-private operations, declared in their own module as an application would.
import { privateProviderOperation } from '@archimancy/archimancy';
import { application, type PartitionedSource, Source } from './feed-factory-source-application.js';

type Pages = PartitionedSource['pages'];
const Upstream = application.inject(Source);
export const readPartitionPage = privateProviderOperation<PartitionedSource, Parameters<Pages['read']>, ReturnType<Pages['read']>>(Upstream, 'pages.read');
export const readPartitionSnapshot = privateProviderOperation<PartitionedSource, Parameters<Pages['snapshot']>, ReturnType<Pages['snapshot']>>(Upstream, 'pages.snapshot');
