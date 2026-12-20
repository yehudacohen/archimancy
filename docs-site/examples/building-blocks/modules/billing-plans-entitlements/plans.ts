// The plans the support inbox sells. Amounts are in cents; `null` means no limit.
import { defineBillingPlanCatalog } from '@archimancy/billing';

export const plans = defineBillingPlanCatalog({
  version: 1,
  namespace: 'support-inbox',
  defaultPlanId: 'free',
  plans: [
    {
      id: 'free', name: 'Free', subject: 'workspace',
      limits: { teams: 1 }, features: { 'ai-triage': false },
      price: null,
    },
    {
      id: 'team', name: 'Team', subject: 'workspace',
      limits: { teams: 10 }, features: { 'ai-triage': true },
      price: { currency: 'usd', base: { month: 4900, year: 49_000 }, extraSeat: { month: 900, year: 9000 }, includedSeats: 3 },
    },
    {
      id: 'scale', name: 'Scale', subject: 'workspace',
      limits: { teams: null }, features: { 'ai-triage': true },
      price: { currency: 'usd', base: { month: 19_900, year: 199_000 } },
    },
  ],
});
