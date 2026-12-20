import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer';
import { dnsCache, type ResolvedHostname, resolveHostname } from 'nodemailer/lib/shared';
import { describe, expect, it, vi } from 'vitest';
import { SmtpNotificationDelivery } from '../src/index';

describe('SMTP dependency transport isolation', () => {
  it('does not promote comments after a quoted recipient into the SMTP envelope', () => {
    const envelope = new MailComposer({
      from: 'sender@example.test',
      to: '"user"@example.test(comment)evil.test',
      subject: 'Example',
      text: 'Example notification',
    }).compile().getEnvelope();
    expect(envelope).toEqual({ from: 'sender@example.test', to: ['user@example.test'] });
  });

  it('bounds the real free-text address parser on a long malformed header', () => {
    const require = createRequire(import.meta.url);
    const parserPath = require.resolve('nodemailer/lib/addressparser');
    // A child deadline contains a regression to the former quadratic search
    // without blocking the test worker. This exercises the installed parser.
    const output = execFileSync(process.execPath, ['-e', `
      const parse = require(${JSON.stringify(parserPath)});
      const result = parse(' >' + '>[x][x]'.repeat(40000));
      process.stdout.write(JSON.stringify(result.map(item => item.address)));
    `], { encoding: 'utf8', timeout: 5_000 });
    expect(JSON.parse(output)).toEqual(['']);
  });

  it('preserves delivery receipts through the patched public transport API', async () => {
    const createTransport = nodemailer.createTransport;
    // Use Nodemailer's real in-process JSON transport for mail construction;
    // this changes only the test's I/O endpoint, not the adapter implementation.
    const transport = createTransport({ jsonTransport: true });
    const close = vi.spyOn(transport, 'close');
    const factory = vi.spyOn(nodemailer, 'createTransport').mockReturnValue(transport);
    try {
      const provider = SmtpNotificationDelivery.fromSecret({
        host: 'smtp.example.test',
        port: 587,
        username: { name: 'smtp', key: 'username' },
        password: { name: 'smtp', key: 'password' },
        sender: { email: 'sender@example.test' },
        async resolveSecret(reference) { return `fixture-${reference.key}`; },
        clock: () => new Date('2026-09-29T12:00:00Z'),
      });
      const receipt = await provider.deliver({
        id: 'notice-a',
        idempotencyKey: 'notice-a',
        recipient: { email: 'recipient@example.test' },
        content: { subject: 'Example', text: 'Example notification' },
      });
      expect(receipt).toMatchObject({
        provider: 'smtp', idempotencyKey: 'notice-a', state: 'queued',
        observedAt: '2026-09-29T12:00:00.000Z',
      });
      expect(receipt.messageId).toMatch(/^<.+>$/);
      expect(factory.mock.calls[0]?.[0]).toMatchObject({
        host: 'smtp.example.test', port: 587, secure: false, requireTLS: true,
        auth: { user: 'fixture-username', pass: 'fixture-password' },
        tls: { servername: 'smtp.example.test', rejectUnauthorized: true },
      });
      expect(close).toHaveBeenCalledOnce();
    } finally {
      factory.mockRestore();
      close.mockRestore();
    }
  });

  it('keeps TLS identity per transport when a relay address is cached', async () => {
    const host = 'smtp-isolation.example.test';
    const previous = dnsCache.get(host);
    // A retained address may have been cached by another transport. The
    // peer's TLS identity must never become authority for this transport.
    const cached = {
      value: { addresses: ['192.0.2.1'], servername: 'first.example.test' },
      expires: Date.now() + 60_000,
    };
    dnsCache.set(host, cached);
    const resolve = (servername: string) => new Promise<ResolvedHostname>((accept, reject) => {
      resolveHostname({ host, servername }, (error, value) => {
        if (error) reject(error);
        else if (value) accept(value);
        else reject(new Error('SMTP hostname resolution returned no value.'));
      });
    });
    try {
      const first = await resolve('first.example.test');
      const second = await resolve('second.example.test');
      expect(first).toMatchObject({ host: '192.0.2.1', servername: 'first.example.test', cached: true });
      expect(second).toMatchObject({ host: '192.0.2.1', servername: 'second.example.test', cached: true });
    } finally {
      if (previous) dnsCache.set(host, previous);
      else dnsCache.delete(host);
    }
  });
});
