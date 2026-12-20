import * as Redacted from "effect/Redacted";

export function assertCredentialSafeState(value: unknown, path = "$"): void {
  if (!value || typeof value !== "object") return;
  if (Redacted.isRedacted(value) || Reflect.has(value, "__redacted__")) {
    throw new Error(
      `Alchemy state ${path} contains a resolved Redacted value. Persist a named credential binding instead.`,
    );
  }
  if (
    Reflect.get(value, "kind") === "Secret" &&
    (Reflect.has(value, "data") || Reflect.has(value, "stringData"))
  ) {
    throw new Error(
      `Alchemy state ${path} contains Kubernetes Secret bytes. Persist only a Secret reference.`,
    );
  }
  for (const [key, entry] of Object.entries(value)) {
    const entryPath = `${path}.${key}`;
    if (
      /^(token|password|privateKey|certData|keyData|kubeconfig)$/i.test(key) &&
      typeof entry === "string" &&
      entry.length > 0
    ) {
      throw new Error(
        `Alchemy state ${entryPath} contains credential material. Persist only a named binding or reference.`,
      );
    }
    if (Array.isArray(entry)) {
      for (const [index, item] of entry.entries()) {
        assertCredentialSafeState(item, `${entryPath}[${index}]`);
      }
    } else {
      assertCredentialSafeState(entry, entryPath);
    }
  }
}
