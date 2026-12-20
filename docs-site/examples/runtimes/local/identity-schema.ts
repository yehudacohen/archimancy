/** Who can sign in: people identified by an email address. Production identity uses this schema. */
export const identitySchema = JSON.stringify({
  $id: 'https://schemas.example.com/person.json',
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    traits: {
      type: 'object',
      properties: { email: { type: 'string', format: 'email' } },
      required: ['email'],
    },
  },
});
