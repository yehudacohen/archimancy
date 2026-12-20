export { PromotedItem, PromotedRetention } from './records';
import { installReadSurfaces } from './read-model';

export const { ReadItems, Dashboard, Status } = installReadSurfaces();
