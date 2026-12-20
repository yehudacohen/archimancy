import type { CoreV1Api, V1Secret } from "@kubernetes/client-node";

export async function generatedSecretClient(
  context: string,
): Promise<CoreV1Api> {
  // static-import-exception: keep the provider declaration/state surface portable.
  const kubernetes = await import("@kubernetes/client-node");
  const config = new kubernetes.KubeConfig();
  config.loadFromDefault();
  config.setCurrentContext(context);
  return config.makeApiClient(kubernetes.CoreV1Api);
}

export async function readGeneratedSecret(
  core: CoreV1Api,
  namespace: string,
  name: string,
): Promise<V1Secret | undefined> {
  return core
    .readNamespacedSecret({ namespace, name })
    .catch((cause: unknown) => {
      if (statusCode(cause) === 404) return undefined;
      throw cause;
    });
}

function statusCode(cause: unknown): number | undefined {
  if (!cause || typeof cause !== "object") return undefined;
  const direct = Reflect.get(cause, "statusCode") ?? Reflect.get(cause, "code");
  if (typeof direct === "number") return direct;
  const body = Reflect.get(cause, "body");
  if (body && typeof body === "object") {
    const bodyCode = Reflect.get(body, "code");
    if (typeof bodyCode === "number") return bodyCode;
  }
  const response = Reflect.get(cause, "response");
  if (response && typeof response === "object") {
    const responseStatus = Reflect.get(response, "statusCode");
    if (typeof responseStatus === "number") return responseStatus;
  }
  const message = Reflect.get(cause, "message");
  return typeof message === "string" && message.includes("HTTP-Code: 404")
    ? 404
    : undefined;
}
