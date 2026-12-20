export const authoredOptimizerShapeSource = `async function optimizerShape(input) {
  const scope = input.scope;
  const [domain, source, evidence, mapping] = await Promise.all([
    scope.domain(), scope.source(), scope.evidence(), scope.mapping(),
  ]);
  const evidenceValue = evidence.value;
  const objectKey = evidenceValue.objectKey;
  const size = evidenceValue.size;
  const contentType = evidenceValue.mediaType;
  const verified = evidenceValue.verified;
  const digest = \`${'${objectKey}:${size}:${contentType}:${verified}'}\`;
  return { domain, source, mapping, digest };
}`;

// This is intentionally a real imported callback rather than a test string.
// Bun 1.4.2 may join declarations, destructure `evidenceValue`, and inline the
// final digest when it produces Function#toString source for this module.
export async function optimizerShape(input: {
  scope: {
    domain(): Promise<string>;
    source(): Promise<string>;
    evidence(): Promise<{ value: { objectKey: string; size: number; mediaType: string; verified: boolean } }>;
    mapping(): Promise<string>;
  };
}) {
  const scope = input.scope;
  const [domain, source, evidence, mapping] = await Promise.all([
    scope.domain(), scope.source(), scope.evidence(), scope.mapping(),
  ]);
  const evidenceValue = evidence.value;
  const objectKey = evidenceValue.objectKey;
  const size = evidenceValue.size;
  const contentType = evidenceValue.mediaType;
  const verified = evidenceValue.verified;
  const digest = `${objectKey}:${size}:${contentType}:${verified}`;
  return { domain, source, mapping, digest };
}
