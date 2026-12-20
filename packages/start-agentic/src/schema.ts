import { applicationApprovalSchema } from '@archimancy/approvals';
import { applicationArtifactSchema } from '@archimancy/artifacts';
import { applicationBillingSchema } from '@archimancy/billing';
import { applicationConversationSchema } from '@archimancy/conversations';
import { applicationEvaluationSchema } from '@archimancy/evals';
import { applicationOperationsSchema } from '@archimancy/operations-ui';
import { applicationUsageSchema } from '@archimancy/usage';

export const applicationAgenticModuleSchema = Object.freeze({
  ...applicationConversationSchema,
  ...applicationApprovalSchema,
  ...applicationArtifactSchema,
  ...applicationBillingSchema,
  ...applicationEvaluationSchema,
  ...applicationOperationsSchema,
  ...applicationUsageSchema,
});
