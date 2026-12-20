/**
 * Rows a transaction-locked participant query may request: one 100-row page
 * plus the row that detects overflow. Larger reads page with `findPage`.
 * Kept free of imports: generated runtimes read it without the authoring modules.
 */
export const applicationModelCommandParticipantQueryLimit = 101;

/**
 * Maximum number of distinct groups returned by one `Model.aggregate(...)` call.
 * Kept free of imports: generated runtimes read it without the authoring modules.
 */
export const applicationModelAggregateGroupLimit = 500;
