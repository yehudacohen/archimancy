import { field, model } from '@archimancy/archimancy/drizzle';

export const Item = model('neutral_items', {
  id: field.text('id').primaryKey(),
});
export const Retention = model('neutral_retention', {
  id: field.text('id').primaryKey(),
});
