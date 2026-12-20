// Neutral fixture: the feed's entity and version, as module helpers its callbacks import.
export const changeEntity = (change: { id: string }) => change.id;
export const changeVersion = (change: { version: number }) => change.version;
