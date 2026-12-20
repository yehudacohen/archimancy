import assert from 'node:assert/strict';
import { test } from 'node:test';
import { harborProbePublisherHost } from './harbor-probe-publisher.mjs';

test('the supplied publisher origin takes precedence over a different node address', () => {
  assert.equal(harborProbePublisherHost('http://publisher.example.test:32080', 32080, '192.0.2.10'),
    'publisher.example.test');
  assert.equal(harborProbePublisherHost('http://198.51.100.20:32080', 32080, '192.0.2.10'),
    '198.51.100.20');
});

test('an explicitly absent publisher origin preserves the node-address probe route', () => {
  assert.equal(harborProbePublisherHost(undefined, 32080, '192.0.2.10'), '192.0.2.10');
});

test('an explicit standard HTTP port is accepted after URL normalization', () => {
  assert.equal(harborProbePublisherHost('http://publisher.example.test:80', 80, '192.0.2.10'),
    'publisher.example.test');
});

test('invalid supplied origins fail instead of silently using the node address', () => {
  for (const origin of [
    '', null, 42, 'not a URL', 'https://publisher.example.test:32080',
    'http://publisher.example.test:32081', 'http://user:password@publisher.example.test:32080',
    'http://publisher.example.test:32080/path', 'http://publisher.example.test:32080?query=1',
    'http://publisher.example.test:32080#fragment',
  ]) {
    assert.throws(() => harborProbePublisherHost(origin, 32080, '192.0.2.10'),
      /publisher origin/);
  }
});
