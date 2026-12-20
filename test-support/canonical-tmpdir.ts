import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Owned roots refuse a symlinked path. On macOS the default temporary
// directory is under /var, a link to /private/var, so tests use its
// canonical path.
process.env.TMPDIR = realpathSync(tmpdir());
