/** Who can sign in: people identified by an email address and a password. Ory Kratos uses this schema. */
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
