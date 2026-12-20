export const STUDIO_OVERLAY_MESSAGE_TYPE = 'archimancy.studio.overlay/v1' as const;

export interface StudioSourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface StudioDomBoundingBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface StudioArchimancyLineage {
  readonly queries?: readonly string[];
  readonly mutations?: readonly string[];
  readonly models?: readonly string[];
}

export interface StudioDomPinPacket {
  readonly apiVersion: 'archimancy.studioDomPin/v1alpha1';
  readonly id: string;
  readonly pinNumber: number;
  readonly createdAt: string;
  readonly routeUrl: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly selector: string;
  readonly domSubtreeHtml: string;
  readonly componentStack: readonly string[];
  readonly sourceLocation?: StudioSourceLocation;
  readonly boundingBox: StudioDomBoundingBox;
  readonly snapshotDataUrl?: string;
  readonly lineage?: StudioArchimancyLineage;
  readonly note: string;
}

export interface CreateStudioDomPinInput {
  readonly id?: string;
  readonly pinNumber: number;
  readonly routeUrl: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly selector: string;
  readonly domSubtreeHtml: string;
  readonly componentStack?: readonly string[];
  readonly sourceLocation?: StudioSourceLocation;
  readonly boundingBox: StudioDomBoundingBox;
  readonly snapshotDataUrl?: string;
  readonly lineage?: StudioArchimancyLineage;
  readonly note?: string;
  readonly createdAt?: string;
}

export type StudioOverlayMessage =
  | { readonly type: typeof STUDIO_OVERLAY_MESSAGE_TYPE; readonly action: 'pin-added'; readonly pin: StudioDomPinPacket }
  | { readonly type: typeof STUDIO_OVERLAY_MESSAGE_TYPE; readonly action: 'pin-removed'; readonly pinId: string }
  | { readonly type: typeof STUDIO_OVERLAY_MESSAGE_TYPE; readonly action: 'mode-changed'; readonly mode: 'observe' | 'annotate' }
  | { readonly type: typeof STUDIO_OVERLAY_MESSAGE_TYPE; readonly action: 'viewport-changed'; readonly width: number; readonly height: number }
  | { readonly type: typeof STUDIO_OVERLAY_MESSAGE_TYPE; readonly action: 'lineage-updated'; readonly lineage: StudioArchimancyLineage };

const MAX_DOM_SUBTREE_CHARS = 8_192;
const MAX_SNAPSHOT_DATA_URL_CHARS = 512 * 1024;

/** Parses `data-archimancy-source="src/components/Card.tsx:42:7"` or React fiber `_debugSource`. */
export function extractSourceLocationFromValue(value: unknown): StudioSourceLocation | undefined {
  if (typeof value === 'string') {
    const match = /^([^:\r\n]+):(\d+)(?::(\d+))?$/u.exec(value.trim());
    if (!match?.[1] || !match[2]) return undefined;
    const line = Number(match[2]);
    const column = match[3] ? Number(match[3]) : undefined;
    if (!Number.isInteger(line) || line < 1) return undefined;
    return Object.freeze({
      file: match[1],
      line,
      ...(column !== undefined && Number.isInteger(column) && column >= 1 ? { column } : {}),
    });
  }
  if (value && typeof value === 'object') {
    const file = Reflect.get(value, 'fileName') ?? Reflect.get(value, 'file');
    const line = Reflect.get(value, 'lineNumber') ?? Reflect.get(value, 'line');
    const column = Reflect.get(value, 'columnNumber') ?? Reflect.get(value, 'column');
    if (typeof file === 'string' && file.trim().length > 0 && typeof line === 'number' && Number.isInteger(line) && line >= 1) {
      return Object.freeze({
        file: file.trim(),
        line,
        ...(typeof column === 'number' && Number.isInteger(column) && column >= 1 ? { column } : {}),
      });
    }
  }
  return undefined;
}

/** Builds a stable, concise CSS selector from a list of ancestor element descriptors. */
export function buildCssSelectorPath(
  ancestors: readonly {
    readonly tag: string;
    readonly id?: string;
    readonly testId?: string;
    readonly classes?: readonly string[];
    readonly nthOfType?: number;
  }[],
): string {
  if (ancestors.length === 0) return 'body';
  const segments: string[] = [];
  for (const node of ancestors) {
    const tag = node.tag.toLowerCase().replace(/[^a-z0-9_-]/gu, '') || 'div';
    if (node.testId && /^[A-Za-z0-9._-]+$/u.test(node.testId)) {
      segments.push(`[data-testid="${node.testId}"]`);
      continue;
    }
    if (node.id && /^[A-Za-z_][A-Za-z0-9_-]*$/u.test(node.id)) {
      segments.push(`#${node.id}`);
      continue;
    }
    const cleanClasses = (node.classes ?? [])
      .filter((name) => /^[A-Za-z_-][A-Za-z0-9_-]*$/u.test(name))
      .slice(0, 2);
    const classPart = cleanClasses.length > 0 ? `.${cleanClasses.join('.')}` : '';
    const nthPart = typeof node.nthOfType === 'number' && node.nthOfType > 1
      ? `:nth-of-type(${node.nthOfType})`
      : '';
    segments.push(`${tag}${classPart}${nthPart}`);
  }
  return segments.join(' > ');
}

/** Formats a pin chip label matching the Studio UI (`#1 CardThumbnail.tsx:42`). */
export function formatPinChipLabel(pin: StudioDomPinPacket): string {
  if (pin.sourceLocation) {
    const basename = pin.sourceLocation.file.split('/').pop() ?? pin.sourceLocation.file;
    return `#${pin.pinNumber} ${basename}:${pin.sourceLocation.line}`;
  }
  const primaryComponent = pin.componentStack[0];
  if (primaryComponent) return `#${pin.pinNumber} ${primaryComponent}`;
  const compactSelector = pin.selector.length > 32 ? `${pin.selector.slice(0, 29)}...` : pin.selector;
  return `#${pin.pinNumber} ${compactSelector}`;
}

/** Validates and normalizes a DOM pin packet before sending it to the Studio Agent Thread. */
export function createStudioDomPinPacket(input: CreateStudioDomPinInput): StudioDomPinPacket {
  if (!Number.isInteger(input.pinNumber) || input.pinNumber < 1) {
    throw new TypeError(`Pin number must be a positive integer, got ${String(input.pinNumber)}.`);
  }
  if (typeof input.selector !== 'string' || input.selector.trim().length === 0) {
    throw new TypeError('Pin selector must be a non-empty CSS selector.');
  }
  if (typeof input.routeUrl !== 'string' || input.routeUrl.trim().length === 0) {
    throw new TypeError('Pin routeUrl must be a non-empty route path or URL.');
  }
  if (
    !Number.isFinite(input.viewport.width)
    || !Number.isFinite(input.viewport.height)
    || input.viewport.width <= 0
    || input.viewport.height <= 0
  ) {
    throw new TypeError('Pin viewport dimensions must be positive finite numbers.');
  }
  if (input.snapshotDataUrl !== undefined) {
    if (!input.snapshotDataUrl.startsWith('data:image/') || input.snapshotDataUrl.length > MAX_SNAPSHOT_DATA_URL_CHARS) {
      throw new TypeError('Pin snapshotDataUrl must be a bounded data:image/* URI.');
    }
  }
  const trimmedSubtree = input.domSubtreeHtml.length > MAX_DOM_SUBTREE_CHARS
    ? `${input.domSubtreeHtml.slice(0, MAX_DOM_SUBTREE_CHARS)}<!-- truncated -->`
    : input.domSubtreeHtml;

  return Object.freeze({
    apiVersion: 'archimancy.studioDomPin/v1alpha1' as const,
    id: input.id ?? `pin-${input.pinNumber}-${Date.now()}`,
    pinNumber: input.pinNumber,
    createdAt: input.createdAt ?? new Date().toISOString(),
    routeUrl: input.routeUrl.trim(),
    viewport: Object.freeze({ width: Math.round(input.viewport.width), height: Math.round(input.viewport.height) }),
    selector: input.selector.trim(),
    domSubtreeHtml: trimmedSubtree,
    componentStack: Object.freeze([...(input.componentStack ?? []).filter((entry) => entry.trim().length > 0)]),
    ...(input.sourceLocation ? { sourceLocation: Object.freeze({ ...input.sourceLocation }) } : {}),
    boundingBox: Object.freeze({
      x: Math.round(input.boundingBox.x),
      y: Math.round(input.boundingBox.y),
      width: Math.round(input.boundingBox.width),
      height: Math.round(input.boundingBox.height),
    }),
    ...(input.snapshotDataUrl !== undefined ? { snapshotDataUrl: input.snapshotDataUrl } : {}),
    ...(input.lineage
      ? {
          lineage: Object.freeze({
            ...(input.lineage.queries ? { queries: Object.freeze([...new Set(input.lineage.queries)]) } : {}),
            ...(input.lineage.mutations ? { mutations: Object.freeze([...new Set(input.lineage.mutations)]) } : {}),
            ...(input.lineage.models ? { models: Object.freeze([...new Set(input.lineage.models)]) } : {}),
          }),
        }
      : {}),
    note: (input.note ?? '').trim(),
  });
}

/**
 * Runtime guard proving the DOM markup overlay is strictly dev-only and never
 * activates in production builds (`NODE_ENV === 'production'`).
 */
export function isStudioOverlayEnabled(environment: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if (environment.NODE_ENV === 'production') return false;
  return environment.ARCHIMANCY_STUDIO_OVERLAY !== '0';
}

export function isStudioOverlayMessage(value: unknown): value is StudioOverlayMessage {
  return (
    typeof value === 'object'
    && value !== null
    && Reflect.get(value, 'type') === STUDIO_OVERLAY_MESSAGE_TYPE
    && typeof Reflect.get(value, 'action') === 'string'
  );
}
