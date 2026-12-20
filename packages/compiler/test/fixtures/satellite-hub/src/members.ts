import { application } from './app.js';
import { VisitIssued } from './contracts.js';

// The hub members module: what the hub's UI and its satellites import.
export { IssueVisit, RenameSite, RetireSite, SiteSummary } from './app.js';

/** Visits, pullable by satellites of the visit's workspace. */
export const Visits = application.events.of(VisitIssued).forSatellites({ scope: 'workspace' });
