import { describe, expect, it } from 'vitest';
import {
  ApplicationApprovalRequiredError,
  applicationApprovalRequiredFromResponse,
  applicationApprovalRequirement,
} from '../src/index.js';

const requirement = { url: 'https://app.example.test/approvals/a1', message: 'Approve archiving the list.', requestState: 'approval-0123456789abcdef' };

describe('approval-required refusal', () => {
  it('carries the approval page, message and retry state, and is recognized only by its brand', () => {
    const error = new ApplicationApprovalRequiredError(requirement);
    expect(applicationApprovalRequirement(error)).toEqual(requirement);
    expect(applicationApprovalRequirement(Object.assign(new Error('x'), requirement))).toBeUndefined();
    expect(applicationApprovalRequirement('approval')).toBeUndefined();
  });

  it('refuses a page URL with credentials or another scheme, and malformed retry state', () => {
    expect(() => new ApplicationApprovalRequiredError({ ...requirement, url: 'https://person:secret@app.example.test/a' })).toThrow(TypeError);
    expect(() => new ApplicationApprovalRequiredError({ ...requirement, url: 'javascript:alert(1)' })).toThrow(TypeError);
    expect(() => new ApplicationApprovalRequiredError({ ...requirement, requestState: 'short' })).toThrow(TypeError);
    expect(() => new ApplicationApprovalRequiredError({ ...requirement, message: ' ' })).toThrow(TypeError);
  });

  it('round-trips through a gateway response body', () => {
    const decoded = applicationApprovalRequiredFromResponse({ approval: requirement });
    expect(decoded && applicationApprovalRequirement(decoded)).toEqual(requirement);
    expect(applicationApprovalRequiredFromResponse({ approval: { ...requirement, url: 'ftp://x' } })).toBeUndefined();
    expect(applicationApprovalRequiredFromResponse({ error: 'other' })).toBeUndefined();
  });
});
