/**
 * Who can sign in: people identified by an email address. In production Ory uses this schema; the Local
 * runtime signs you in as a local developer, so development needs no accounts.
 */
export const identitySchema = JSON.stringify({
  $id: 'https://schemas.example.com/person.json',
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    traits: {
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email', 'ory.sh/kratos': { credentials: { password: { identifier: true } } } },
      },
      required: ['email'],
      additionalProperties: false,
    },
  },
});
