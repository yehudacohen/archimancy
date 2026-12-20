import { type ReceiptDocument, ReceiptPrinter } from '@archimancy/devices';

/** The customer's and the merchant's copies: two calls of one member, so each names its site. */
export async function printCopies(document: ReceiptDocument): Promise<void> {
  await ReceiptPrinter.named('receipt').print({ document }, { site: 'customer' });
  await ReceiptPrinter.named('receipt').print({ document }, { site: 'merchant' });
}
