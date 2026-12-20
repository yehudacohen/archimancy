import type {
  ApplicationDestinationScopeRequest,
  ApplicationDestinationScopeVerification,
  ApplicationStreamProcessContext,
} from '@archimancy/archimancy';

export async function admitDestinationFromDependency(
  context: Pick<ApplicationStreamProcessContext, 'admitDestinationScope'>,
  request: ApplicationDestinationScopeRequest,
  verify: (
    evidence: ApplicationDestinationScopeVerification,
  ) => boolean | Promise<boolean>,
) {
  const { admitDestinationScope: admit } = context;
  return admit(request, verify);
}
