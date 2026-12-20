import { isApplicationPemCertificateBundle } from "@archimancy/deployment-contract";
import * as Provider from "alchemy/Provider";
import { type Resource as AlchemyResource, Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { type ApplicationKubernetesApiTransport, applicationEksApiTransport } from "./aws-platform-final-backup.js";

export interface ApplicationKubernetesPublicCertificateProps {
  /** The EKS cluster the Secret lives in, reached with the platform's own credential. */
  readonly clusterName: string;
  readonly endpoint: string;
  readonly certificateAuthorityData: string;
  readonly region: string;
  readonly awsProfile?: string;
  readonly namespace: string;
  readonly name: string;
  /** The Secret key holding the public certificate, for example `ca.crt`. */
  readonly key: string;
  /** Readiness of the resource that issues the Secret; only orders this read. */
  readonly after?: unknown;
}

export interface ApplicationKubernetesPublicCertificateState {
  readonly namespace: string;
  readonly name: string;
  readonly key: string;
  /** PEM certificates only. */
  readonly certificate: string;
}

type ApplicationKubernetesPublicCertificateResource = AlchemyResource<
  "Archimancy.Kubernetes.PublicCertificate",
  ApplicationKubernetesPublicCertificateProps,
  ApplicationKubernetesPublicCertificateState
>;

/**
 * Publishes the public certificate held in one key of a Kubernetes Secret, for
 * example a database operator's server CA, read with the platform's authority.
 * Only that key is retained, and only when it is PEM certificates: key
 * material in the same Secret never leaves this read.
 */
export const ApplicationKubernetesPublicCertificate = Resource<ApplicationKubernetesPublicCertificateResource>(
  "Archimancy.Kubernetes.PublicCertificate",
);

/** Reads the certificate through a Kubernetes API transport; the provider passes EKS's, tests a fake. */
export async function readApplicationKubernetesPublicCertificate(
  transport: ApplicationKubernetesApiTransport,
  props: Pick<ApplicationKubernetesPublicCertificateProps, "namespace" | "name" | "key">,
): Promise<ApplicationKubernetesPublicCertificateState> {
  const path = `/api/v1/namespaces/${encodeURIComponent(props.namespace)}/secrets/${encodeURIComponent(props.name)}`;
  const response = await transport({ method: "GET", path });
  if (response.status !== 200) throw new Error(`KUBERNETES_PUBLIC_CERTIFICATE_UNAVAILABLE: ${props.namespace}/${props.name} returned ${response.status}.`);
  const data = response.body && typeof response.body === "object" ? Reflect.get(response.body, "data") : undefined;
  const encoded = data && typeof data === "object" ? Reflect.get(data, props.key) : undefined;
  const certificate = typeof encoded === "string" ? Buffer.from(encoded, "base64").toString("utf8").trim() : "";
  if (!isApplicationPemCertificateBundle(certificate)) {
    throw new Error(`KUBERNETES_PUBLIC_CERTIFICATE_INVALID: ${props.namespace}/${props.name} key ${props.key} is not PEM certificates only.`);
  }
  return { namespace: props.namespace, name: props.name, key: props.key, certificate: `${certificate}\n` };
}

const transportOf = (props: ApplicationKubernetesPublicCertificateProps) => applicationEksApiTransport(
  { clusterName: props.clusterName, endpoint: props.endpoint, certificateAuthorityData: props.certificateAuthorityData, region: props.region },
  props.awsProfile ? { awsProfile: props.awsProfile } : {},
);

export function applicationKubernetesPublicCertificateProvider() {
  return Provider.succeed(ApplicationKubernetesPublicCertificate, {
    version: 1,
    list: () => Effect.succeed([]),
    // typecast: Kubernetes API failures surface to Alchemy as defects of the apply.
    read: ({ olds }) => (olds ? Effect.promise(() => readApplicationKubernetesPublicCertificate(transportOf(olds), olds)) : Effect.succeed(undefined)) as never,
    // typecast: Kubernetes API failures surface to Alchemy as defects of the apply.
    reconcile: ({ news }) => Effect.promise(() => readApplicationKubernetesPublicCertificate(transportOf(news), news)) as never,
    // typecast: nothing was created (the Secret belongs to its issuer), so delete has no effect to type.
    delete: () => Effect.void as never,
  });
}
