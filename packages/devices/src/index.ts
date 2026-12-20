import { type ApplicationProviderOperationCallOptions, defineApplicationProvider } from '@archimancy/archimancy';
import type { BarcodeScan, CashDrawerStatus, OpenCashDrawerResult, PrintReceiptResult, ReceiptDocument, ReceiptPrinterStatus } from './contracts.js';

/**
 * Device capabilities for satellites (design 5.1.1, G19), one token per
 * UnifiedPOS category driven locally. An application names the device it
 * uses (`ReceiptPrinter.named('receipt')`); each install binds that name to a
 * concrete device at enrollment. A handler calls the named token
 * (`ReceiptPrinter.named('receipt').print({ document })`), and the call runs in
 * the install's device runtime: printing and drawer kicks are managed effects
 * with receipts, run one at a time per physical device. Each category's
 * operations are in their own module (`@archimancy/devices/receipt-printer`,
 * `/cash-drawer`, `/barcode-scanner`), so a build carries only the
 * categories it calls. Their id is the call's (the execution and the call site),
 * so a retried command never prints twice; `id` in the input overrides it, for
 * a deliberate reprint.
 */
export type {
  ApplicationDeviceRuntime,
  BarcodeScan,
  CashDrawerStatus,
  DeviceEffectRequest,
  OpenCashDrawerResult,
  PrintReceiptRequest,
  PrintReceiptResult,
  ReceiptAlignment,
  ReceiptBarcodeSymbology,
  ReceiptBlock,
  ReceiptDocument,
  ReceiptPrinterStatus,
} from './contracts.js';

/** The implementation kind every device binding carries; the graph's provider nodes record it. */
const applicationDeviceBindingKind = 'archimancy.device-binding';

/** How a device token is implemented: bound per install at enrollment, or a virtual device (tests, `archimancy dev`). */
export interface ApplicationDeviceBinding {
  readonly kind: typeof applicationDeviceBindingKind;
  readonly source: 'install' | 'virtual';
}

const isDeviceBinding = (value: unknown): value is ApplicationDeviceBinding => typeof value === 'object' && value !== null
  && Reflect.get(value, 'kind') === applicationDeviceBindingKind
  && (Reflect.get(value, 'source') === 'install' || Reflect.get(value, 'source') === 'virtual');

export const DeviceBindings = Object.freeze({
  /** The device the install bound under the token's name at enrollment. */
  install: (): ApplicationDeviceBinding => Object.freeze({ kind: applicationDeviceBindingKind, source: 'install' }),
  /** A virtual device (Appendix B). */
  virtual: (): ApplicationDeviceBinding => Object.freeze({ kind: applicationDeviceBindingKind, source: 'virtual' }),
});

/** A device effect's input: `id` replaces the call's own id (a reprint is a new id). */
export interface DeviceEffectInput {
  readonly id?: string;
}

export interface ReceiptPrinterOperations {
  print(input: DeviceEffectInput & { readonly document: ReceiptDocument }, options?: ApplicationProviderOperationCallOptions): Promise<PrintReceiptResult>;
  status(input?: Readonly<Record<string, never>>, options?: ApplicationProviderOperationCallOptions): Promise<ReceiptPrinterStatus | undefined>;
}

export interface CashDrawerOperations {
  open(input?: DeviceEffectInput, options?: ApplicationProviderOperationCallOptions): Promise<OpenCashDrawerResult>;
  status(input?: Readonly<Record<string, never>>, options?: ApplicationProviderOperationCallOptions): Promise<CashDrawerStatus>;
}

export interface BarcodeScannerOperations {
  take(input?: { readonly timeoutMs?: number }, options?: ApplicationProviderOperationCallOptions): Promise<BarcodeScan | undefined>;
}

const operate = { kind: 'provider' as const, operations: ['device.write' as const, 'device.read' as const] };
const read = { kind: 'provider' as const, operations: ['device.read' as const] };

export const ReceiptPrinter = defineApplicationProvider<ApplicationDeviceBinding, ReceiptPrinterOperations>({
  interface: 'ReceiptPrinter',
  version: 'v1alpha1',
  description: 'A receipt printer (UnifiedPOS POSPrinter) speaking ESC/POS over TCP, USB or serial.',
  requirements: ['a device bound to the token name on each install'],
  guarantees: ['a print runs at most once per logical id', 'jobs on one printer run one at a time'],
  runtime: {
    operations: {
      print: { module: '@archimancy/devices/receipt-printer', export: 'printReceipt', receivesCall: true, access: operate },
      status: { module: '@archimancy/devices/receipt-printer', export: 'receiptPrinterStatus', receivesCall: true, access: read },
    },
  },
  accepts: isDeviceBinding,
});

export const CashDrawer = defineApplicationProvider<ApplicationDeviceBinding, CashDrawerOperations>({
  interface: 'CashDrawer',
  version: 'v1alpha1',
  description: 'A cash drawer opened by a drawer-kick pulse through its receipt printer.',
  requirements: ['a drawer wired to a bound receipt printer on each install'],
  guarantees: ['a drawer opens at most once per logical id; an unknown outcome is never retried'],
  runtime: {
    operations: {
      open: { module: '@archimancy/devices/cash-drawer', export: 'openCashDrawer', receivesCall: true, access: operate },
      status: { module: '@archimancy/devices/cash-drawer', export: 'cashDrawerStatus', receivesCall: true, access: read },
    },
  },
  accepts: isDeviceBinding,
});

export const BarcodeScanner = defineApplicationProvider<ApplicationDeviceBinding, BarcodeScannerOperations>({
  interface: 'BarcodeScanner',
  version: 'v1alpha1',
  description: 'A barcode scanner attached to the satellite (serial); keyboard-wedge scanners are read by the browser or UI client itself.',
  requirements: ['a scanner bound to the token name on each install'],
  guarantees: ['scans are data and are never interpreted as commands'],
  runtime: {
    operations: {
      take: { module: '@archimancy/devices/barcode-scanner', export: 'takeBarcodeScan', receivesCall: true, access: read },
    },
  },
  accepts: isDeviceBinding,
});
