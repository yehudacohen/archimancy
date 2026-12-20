import ReceiptPrinterEncoder from '@point-of-sale/receipt-printer-encoder';
import type { ReceiptDocument } from './contracts.js';

/**
 * ESC/POS encoding through `@point-of-sale/receipt-printer-encoder` (MIT,
 * maintained): code pages, tables, barcodes and QR codes are its job. This
 * module maps the neutral receipt document onto it; the real-time commands
 * (status, drawer kick) are in `escpos-realtime.ts`, so a drawer alone
 * carries no encoder.
 */
export interface EscPosEncodingOptions {
  /** Characters per line at normal size; 42 on most 80 mm printers, 32 on 58 mm. */
  readonly columns?: number;
  /** A model id the encoder knows (its code-page mapping and capabilities); generic ESC/POS otherwise. */
  readonly printerModel?: string;
}

export function encodeReceiptDocument(document: ReceiptDocument, options: EscPosEncodingOptions = {}): Uint8Array {
  const encoder = new ReceiptPrinterEncoder({
    language: 'esc-pos',
    columns: options.columns ?? 42,
    ...(options.printerModel ? { printerModel: printerModelOf(options.printerModel) } : {}),
  });
  encoder.initialize();
  for (const block of document.blocks) {
    if ('text' in block) {
      encoder.align(block.align ?? 'left');
      if (block.bold) encoder.bold(true);
      if (block.underline) encoder.underline(true);
      if (block.size && block.size > 1) encoder.size(block.size, block.size);
      encoder.line(block.text);
      if (block.size && block.size > 1) encoder.size(1, 1);
      if (block.underline) encoder.underline(false);
      if (block.bold) encoder.bold(false);
      encoder.align('left');
    } else if ('rule' in block) {
      encoder.rule({ style: block.rule === 'double' ? 'double' : 'single' });
    } else if ('table' in block) {
      encoder.table(block.table.columns.map(column => ({ width: column.width, align: column.align ?? 'left' })), block.table.rows.map(row => [...row]));
    } else if ('barcode' in block) {
      encoder.align('center').barcode(block.barcode, block.symbology, { height: block.height ?? 60, text: 'below' }).align('left');
    } else if ('qr' in block) {
      encoder.align('center').qrcode(block.qr, { model: 2, size: block.moduleSize ?? 6, errorlevel: 'm' }).align('left');
    } else if ('feed' in block) {
      encoder.newline(block.feed);
    }
  }
  if (document.cut !== false) encoder.cut(document.cut === 'full' ? 'full' : 'partial');
  return encoder.encode();
}

type PrinterModel = NonNullable<ConstructorParameters<typeof ReceiptPrinterEncoder>[0]>['printerModel'];

/** The encoder's `printerModels` lists exactly the ids of its PrinterModel union. */
function isPrinterModel(id: string): id is string & PrinterModel {
  return ReceiptPrinterEncoder.printerModels.some(candidate => candidate.id === id);
}

function printerModelOf(id: string): PrinterModel {
  if (!isPrinterModel(id)) throw new Error(`The ESC/POS encoder doesn't know printer model ${id}.`);
  return id;
}
