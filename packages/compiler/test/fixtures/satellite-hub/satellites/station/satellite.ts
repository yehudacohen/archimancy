import { satellite } from '@archimancy/archimancy';
import { BarcodeScanner, DeviceBindings, ReceiptPrinter } from '@archimancy/devices';
import * as hub from '../../src/members.js';
import { FieldOperator } from '../../src/roles.js';

export { printCopies } from './receipts.js';

/**
 * A satellite whose handlers only print: its runtime composes the device host with the
 * printer alone, on a store whose migrations create its tables. The scanner is bound and
 * never called, so none of its code ships.
 */
export const station = satellite(hub, 'station', { role: FieldOperator });

export const printer = station.provide(ReceiptPrinter.named('receipt'), DeviceBindings.install());
export const scanner = station.provide(BarcodeScanner.named('front'), DeviceBindings.install());
