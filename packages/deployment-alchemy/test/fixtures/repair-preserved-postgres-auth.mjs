// Explicit repair qualification for a failed, newly created test database only.
// This is not a production migration or a replacement for native reconciliation.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const root = await realpath(process.argv[2]);
const original = JSON.parse(await readFile(join(root, 'receipt.json'), 'utf8'));
assert.equal(await realpath(original.root), root);
assert.equal(original.context, 'orbstack');
assert.equal(original.status, 'failed-preserved');
assert.equal(original.runtimeBootstrap, true);
assert.equal(original.checks.initialApply, true);
assert.equal(original.checks.sameIdentityReapply, undefined);
assert.match(original.containerName, /^archimancy-native-pg-[a-f0-9]{16}$/u);
assert.equal(original.volumeName, `${original.containerName}-data`);
assert.match(original.containerId, /^[a-f0-9]{64}$/u);
const exec = promisify(execFile);
const docker = async argv => (await exec('docker', ['--context', 'orbstack', ...argv], { timeout: 30000, maxBuffer: 1024 * 1024 })).stdout.trim();
const receipt = { originalReceipt: join(root, 'receipt.json'), containerId: original.containerId, volumeName: original.volumeName, checks: {}, status: 'prepared' };
const receiptPath = join(root, 'authentication-repair-receipt.json');
await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
const save = () => writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
const secret = await readFile(join(root, 'runtime-credential'), 'utf8');
const sql = async query => docker(['exec', original.containerId, 'psql', '-X', '-U', 'archimancy', '-d', 'archimancy', '-v', 'ON_ERROR_STOP=1', '-Atc', query]);
const runtimeSql = async (query, password = secret) => (await exec('docker', [
  '--context', 'orbstack', 'exec', '-e', 'PGPASSWORD', original.containerId,
  'psql', '-X', '-h', '127.0.0.1', '-U', 'archimancy_runtime', '-d', 'archimancy', '-v', 'ON_ERROR_STOP=1', '-Atc', query,
], { env: { ...process.env, PGPASSWORD: password }, timeout: 30000, maxBuffer: 1024 * 1024 })).stdout.trim();
const denied = async (query, message, password = secret) => {
  let matched = false;
  try { await runtimeSql(query, password); } catch (error) { matched = String(error.stderr).includes(message); }
  assert.ok(matched, 'Expected database denial was not observed');
};
const ready = async () => {
  for (let attempt = 0; attempt < 60; attempt++) {
    try { if (await sql('SELECT 1') === '1') return; } catch { /* bounded readiness */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Readiness timeout');
};
try {
  assert.equal(await docker(['inspect', original.containerName, '--format', '{{.Id}}']), original.containerId);
  assert.equal(await docker(['inspect', original.containerId, '--format', '{{.State.Status}}']), 'exited');
  assert.equal(await docker(['inspect', original.containerId, '--format', '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}']), original.volumeName);
  await docker(['start', original.containerId]);
  await ready();
  assert.equal(await sql('SELECT value FROM native_retention WHERE id = 1'), 'retained-row');
  assert.equal(await runtimeSql('SELECT 1', `${secret}-incorrect`), '1');
  receipt.checks.originalPasswordFailureReproduced = true; await save();
  // Preserve the old HBA file once. Change only host trust methods; local socket
  // administration stays available. Execute as the volume's PostgreSQL owner.
  await docker(['exec', '-u', 'postgres', original.containerId, 'sh', '-c', String.raw`set -eu
umask 077
file="$PGDATA/pg_hba.conf"
test ! -e "$file.before-archimancy-auth-repair"
cp "$file" "$file.before-archimancy-auth-repair"
sed -E '/^[[:space:]]*host[[:space:]]/s/[[:space:]]trust([[:space:]]|$)/ scram-sha-256\1/' "$file" > "$file.archimancy-auth-repair"
mv "$file.archimancy-auth-repair" "$file"`]);
  assert.equal(await sql('SELECT pg_reload_conf()'), 't');
  assert.equal(await sql("SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL OR (type = 'host' AND auth_method = 'trust')"), '0');
  // Wait for SIGHUP to take effect, then require the specific authentication error.
  for (let attempt = 0; attempt < 40; attempt++) {
    try { await denied('SELECT 1', 'password authentication failed', `${secret}-incorrect`); break; }
    catch { if (attempt === 39) throw new Error('Authentication repair not active'); }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(await runtimeSql('SELECT current_user'), 'archimancy_runtime');
  assert.equal(await runtimeSql('SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolinherit FROM pg_roles WHERE rolname = current_user'), 'f|f|f|f|f|f');
  await denied('SELECT * FROM native_retention', 'permission denied');
  await denied('CREATE ROLE forbidden_runtime_role', 'permission denied');
  await runtimeSql("CREATE TABLE runtime_retention (id integer PRIMARY KEY, value text NOT NULL); INSERT INTO runtime_retention VALUES (1, 'runtime-retained-row');");
  await sql("CREATE TABLE restricted_rows (id integer PRIMARY KEY); INSERT INTO restricted_rows VALUES (1), (2); ALTER TABLE restricted_rows ENABLE ROW LEVEL SECURITY; CREATE POLICY one_row ON restricted_rows TO archimancy_runtime USING (id = 1); GRANT SELECT ON restricted_rows TO archimancy_runtime;");
  assert.equal(await runtimeSql('SELECT id FROM restricted_rows ORDER BY id'), '1');
  receipt.checks.runtimeAccessAndRls = true; await save();
  await docker(['stop', original.containerId]);
  await docker(['start', original.containerId]);
  await ready();
  await denied('SELECT 1', 'password authentication failed', `${secret}-incorrect`);
  assert.equal(await runtimeSql('SELECT value FROM runtime_retention WHERE id = 1'), 'runtime-retained-row');
  assert.equal(await runtimeSql('SELECT id FROM restricted_rows ORDER BY id'), '1');
  assert.equal(await sql('SELECT value FROM native_retention WHERE id = 1'), 'retained-row');
  assert.equal(await docker(['inspect', original.containerName, '--format', '{{.Id}}']), original.containerId);
  receipt.checks.sameContainerDataAndAuthAfterRestart = true;
  receipt.status = 'passed'; await save();
} catch {
  receipt.status = 'failed-preserved'; await save();
  process.exitCode = 1;
} finally {
  try { await docker(['stop', original.containerId]); receipt.checks.stoppedPreserved = true; await save(); }
  catch { process.exitCode = 1; }
  console.log(`Repair receipt: ${receiptPath}`);
}
