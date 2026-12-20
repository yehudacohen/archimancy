import { field, model } from '@archimancy/archimancy/drizzle';

export const Workspace = model('neutral_workspace', {
  id: field.text('id').primaryKey(),
  owner: field.text('owner').notNull(),
}, { name: 'Workspace' });
export const Membership = model('neutral_membership', {
  id: field.text('id').primaryKey(),
  workspace: field.text('workspace').notNull(),
  principal: field.text('principal').notNull(),
  role: field.text('role').notNull(),
}, { name: 'Membership' });
export const Invitation = model('neutral_invitation', {
  id: field.text('id').primaryKey(),
  workspace: field.text('workspace').notNull(),
}, { name: 'Invitation' });
