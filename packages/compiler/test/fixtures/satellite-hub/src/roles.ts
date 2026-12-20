import { application, RenameSite, SiteSummary } from './app.js';

/** The role field operators hold on the hub. It is the ceiling of the field satellite's grant. */
export const FieldOperator = application.role('field-operator');
FieldOperator.can(SiteSummary);
FieldOperator.can(RenameSite);
