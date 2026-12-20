// Neutral fixture: a helper in its own module that receives a feed-shaped value and resyncs it.
export async function restartThrough(source: { resync(options: { readonly restart: true }): Promise<{ handled: number; pages: number }> }) {
  const run = await source.resync({ restart: true });
  return { handled: run.handled, pages: run.pages };
}
