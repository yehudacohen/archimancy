// Neutral fixture helpers: they receive the models as a captured record and delete through it.
export interface DeleteModel {
  delete(input: { readonly identity: string }): Promise<unknown>;
  deleteMany(input: { readonly identities: readonly string[] }): Promise<unknown>;
}
export interface DeleteModels { readonly Item: DeleteModel }

/** Deletes the first identity with Model.delete and the rest with one Model.deleteMany. */
export async function removeThrough(models: DeleteModels, identities: readonly string[]) {
  const [first, ...rest] = identities;
  if (first !== undefined) await models.Item.delete({ identity: first });
  if (rest.length > 0) await models.Item.deleteMany({ identities: rest });
  return { deleted: identities.length };
}
