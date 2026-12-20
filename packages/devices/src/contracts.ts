/**
 * Neutral device contracts, shaped like the UnifiedPOS categories (design
 * 5.1.1): a receipt printer (POSPrinter), a cash drawer, a barcode scanner.
 * Nothing here names a product or a vendor.
 */

export type ReceiptAlignment = 'left' | 'center' | 'right';

export type ReceiptBarcodeSymbology = 'upca' | 'upce' | 'ean13' | 'ean8' | 'code39' | 'itf' | 'codabar' | 'code93' | 'code128';

export type ReceiptBlock =
  | { readonly text: string; readonly align?: ReceiptAlignment; readonly bold?: boolean; readonly underline?: boolean; readonly size?: 1 | 2 | 3 }
  | { readonly rule: 'single' | 'double' }
  | { readonly table: { readonly columns: readonly { readonly width: number; readonly align?: ReceiptAlignment }[]; readonly rows: readonly (readonly string[])[] } }
  | { readonly barcode: string; readonly symbology: ReceiptBarcodeSymbology; readonly height?: number }
  | { readonly qr: string; readonly moduleSize?: number }
  | { readonly feed: number };

/** What a receipt printer prints: blocks, then a cut unless `cut: false`. */
export interface ReceiptDocument {
  readonly blocks: readonly ReceiptBlock[];
  readonly cut?: 'partial' | 'full' | false;
}

export interface ReceiptPrinterStatus {
  readonly online: boolean;
  readonly coverOpen: boolean;
  readonly paperOut: boolean;
  readonly paperNearEnd: boolean;
}

export interface CashDrawerStatus {
  /** `undefined` when the printer can't report its drawer port. */
  readonly open: boolean | undefined;
}

export interface BarcodeScan {
  readonly data: string;
  readonly at: string;
}

/**
 * A device request names its effect: the logical id is the idempotency
 * identity. The same id never acts twice; a second call answers with the
 * recorded outcome. A new physical act needs a new id (a reprint, a manual
 * drawer open).
 */
export interface DeviceEffectRequest {
  /** The named device, as the install binds it (`ReceiptPrinter.named('receipt')` is `receipt`). */
  readonly device: string;
  readonly id: string;
}

export interface PrintReceiptRequest extends DeviceEffectRequest {
  readonly document: ReceiptDocument;
}

export interface PrintReceiptResult {
  readonly bytes: number;
  /** True when this id had already printed: nothing was sent again. */
  readonly replayed: boolean;
}

export interface OpenCashDrawerResult {
  readonly replayed: boolean;
}

/** The runtime the device tokens' operations reach, per install. */
export interface ApplicationDeviceRuntime {
  printReceipt(request: PrintReceiptRequest): Promise<PrintReceiptResult>;
  receiptPrinterStatus(request: { readonly device: string }): Promise<ReceiptPrinterStatus | undefined>;
  openCashDrawer(request: DeviceEffectRequest): Promise<OpenCashDrawerResult>;
  cashDrawerStatus(request: { readonly device: string }): Promise<CashDrawerStatus>;
  /** The next scan from a satellite-attached scanner, or none within `timeoutMs`. */
  takeBarcodeScan(request: { readonly device: string; readonly timeoutMs?: number }): Promise<BarcodeScan | undefined>;
  close(): Promise<void>;
}
