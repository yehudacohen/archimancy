import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('retains an actual fsynced phase snapshot when a neutral compiler parent exits without returning admission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-admission-abort-'));
  const program = join(root, 'parent.mjs');
  // Canonical supplier diagnostics only; build:packages is required. No app,
  // provider, SQL, compiler emission or consumer source executes in this child.
  const sink = new URL('../dist/local-native-admission-observation-sink.js', import.meta.url).href;
  const observation = new URL('../../compiler/dist/pipeline/compilation-observation.js', import.meta.url).href;
  await writeFile(program, `import {createLocalNativeAdmissionObservationSink} from ${JSON.stringify(sink)};
import {createCompilationObservation,observeCompilationPhase} from ${JSON.stringify(observation)};
const sink=await createLocalNativeAdmissionObservationSink(${JSON.stringify(root)});
const observer=createCompilationObservation({onSnapshot:value=>sink.capture(value)});
await observer.run(()=>observeCompilationPhase('bundling',async()=>{
  const deadline=performance.now()+3000;
  while(sink.status().latestSequence<2){if(performance.now()>deadline)throw Error('NEUTRAL_SINK_NOT_DURABLE');await new Promise(resolve=>setTimeout(resolve,10));}
  process.exit(17);
}));
`);
  try {
    await expect(promisify(execFile)(process.execPath, [program], { timeout: 5000, maxBuffer: 16_384 })).rejects.toMatchObject({ code: 17 });
    const directory = join(root, 'owner-diagnostics', 'admission-observations');
    const entries = (await readdir(directory)).filter(name => name !== '.retention-slots'); expect(entries).toHaveLength(1);
    const data = JSON.parse(await readFile(join(directory, entries[0] ?? '', 'latest.json'), 'utf8'));
    expect(data.observation).toMatchObject({ state: 'active', phases: [{ phase: 'bundling', active: 1 }] });
    expect(JSON.stringify(data)).not.toContain(root);
  } finally { await rm(root, { recursive: true, force: true }); }
});
