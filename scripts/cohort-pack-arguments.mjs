// Arguments of the canonical cohort packer:
//   <absolute cohort-pack-* output> [--portable-compiler-unit [--proof-deadline-ms <1..120000>]]
// The proof deadline is the same per-proof bound as the Local compiler host
// policy's proofDeadlineMs; omitted, the compiler's 30 s default applies.
export function parseCohortPackArguments(argv) {
  const [output, ...flags] = argv;
  let portableCompilerUnit = false;
  let proofDeadlineMs;
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index];
    if (flag === '--portable-compiler-unit' && !portableCompilerUnit) portableCompilerUnit = true;
    else if (flag === '--proof-deadline-ms' && proofDeadlineMs === undefined) {
      const value = flags[++index];
      if (value === undefined || !/^[1-9][0-9]{0,5}$/u.test(value) || Number(value) > 120000) {
        throw new Error('--proof-deadline-ms takes an integer from 1 through 120000.');
      }
      proofDeadlineMs = Number(value);
    } else throw new Error('Unsupported cohort pack arguments.');
  }
  if (proofDeadlineMs !== undefined && !portableCompilerUnit) {
    throw new Error('--proof-deadline-ms applies only with --portable-compiler-unit.');
  }
  if (!output || !output.startsWith('/')) throw new Error('Provide a fresh absolute cohort-pack output path.');
  return Object.freeze({ output, portableCompilerUnit, ...(proofDeadlineMs === undefined ? {} : { proofDeadlineMs }) });
}
