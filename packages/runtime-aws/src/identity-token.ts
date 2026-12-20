import {
  GetWebIdentityTokenCommand,
  type GetWebIdentityTokenCommandOutput,
  STSClient,
  type STSClientConfig,
} from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';

const awsStsProfileEnvironmentName = 'ARCHIMANCY_AWS_STS_PROFILE';

/** Structural twin of runtime-ai's identity token source; runtime-aws does not depend on runtime-ai. */
export interface ApplicationAwsIdentityTokenSource {
  readonly kind: 'aws-sts';
  mint(request: { readonly audience: string }): Promise<{ readonly token: string; readonly expiresAt: number }>;
}

export interface ApplicationAwsIdentityTokenSourceOptions {
  readonly region?: string;
  /** Token lifetime, 60 to 3600 seconds. Default 900. */
  readonly durationSeconds?: number;
  readonly signingAlgorithm?: 'RS256' | 'ES384';
  /** Explicit AWS INI/SSO/credential_process profile; overrides `ARCHIMANCY_AWS_STS_PROFILE` and bypasses `AWS_ACCESS_KEY_ID`. */
  readonly profile?: string;
  /** Process environment consulted for `ARCHIMANCY_AWS_STS_PROFILE` and INI file paths (defaults to `process.env`). */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Extra STS client settings; the default credential chain supplies the workload's ambient identity when no STS profile is set. */
  readonly clientConfig?: STSClientConfig;
  /** Replaces `new STSClient(config)` for unit tests verifying resolved client credentials without network calls. */
  readonly createClient?: (config: STSClientConfig) => Pick<STSClient, 'send'>;
  /** Replaces the STS client, for tests and custom transports. */
  readonly send?: (input: {
    readonly audience: string;
    readonly durationSeconds: number;
    readonly signingAlgorithm: 'RS256' | 'ES384';
  }) => Promise<Pick<GetWebIdentityTokenCommandOutput, 'WebIdentityToken' | 'Expiration'>>;
  readonly now?: () => number;
}

/**
 * Mints the workload's AWS identity as a signed web identity token (STS
 * `GetWebIdentityToken`). When an explicit profile is supplied (via `options.profile`
 * or `ARCHIMANCY_AWS_STS_PROFILE`), STS authenticates directly through `fromIni({ profile })`
 * so ambient object-storage `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` credentials
 * cannot hijack federation. Otherwise the ambient AWS credential chain (Pod Identity,
 * IRSA, instance role) is used. The token is returned to the caller only; never logged.
 */
export function awsStsIdentityTokenSource(
  options: ApplicationAwsIdentityTokenSourceOptions = {},
): ApplicationAwsIdentityTokenSource {
  const durationSeconds = options.durationSeconds ?? 900;
  const signingAlgorithm = options.signingAlgorithm ?? 'RS256';
  if (!Number.isInteger(durationSeconds) || durationSeconds < 60 || durationSeconds > 3600) {
    throw new Error('AWS identity token duration must be 60 to 3600 seconds.');
  }
  const now = options.now ?? Date.now;
  let send = options.send;
  return {
    kind: 'aws-sts',
    async mint({ audience }) {
      send ??= stsSender(options);
      const response = await send({ audience, durationSeconds, signingAlgorithm });
      if (!response.WebIdentityToken) throw new Error('AWS STS returned no web identity token.');
      return {
        token: response.WebIdentityToken,
        expiresAt: response.Expiration?.getTime() ?? now() + durationSeconds * 1000,
      };
    },
  };
}

function stsSender(
  options: ApplicationAwsIdentityTokenSourceOptions,
): NonNullable<ApplicationAwsIdentityTokenSourceOptions['send']> {
  const environment = options.environment ?? process.env;
  const profile = options.profile?.trim() || environment[awsStsProfileEnvironmentName]?.trim() || undefined;
  const configFilepath = environment.AWS_CONFIG_FILE?.trim() || undefined;
  const filepath = environment.AWS_SHARED_CREDENTIALS_FILE?.trim() || undefined;
  const credentials = options.clientConfig?.credentials ?? (profile
    ? fromIni({
      profile,
      ...(configFilepath ? { configFilepath } : {}),
      ...(filepath ? { filepath } : {}),
    })
    : undefined);
  const clientConfig: STSClientConfig = {
    ...options.clientConfig,
    ...(credentials ? { credentials } : {}),
    ...(options.region ? { region: options.region } : {}),
  };
  const client = options.createClient ? options.createClient(clientConfig) : new STSClient(clientConfig);
  return (input) => client.send(new GetWebIdentityTokenCommand({
    Audience: [input.audience],
    DurationSeconds: input.durationSeconds,
    SigningAlgorithm: input.signingAlgorithm,
  }));
}
