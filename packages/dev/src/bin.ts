#!/usr/bin/env node

import { installArchimancyDevelopmentSkills } from './skills.js';

const args = process.argv.slice(2);
const usage = 'Usage: archimancy-skills install [repository-directory]';

if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else if (args[0] === 'install' && args.length <= 2 && !args[1]?.startsWith('-')) {
  try {
    const result = installArchimancyDevelopmentSkills(args[1]);
    console.log(`Installed @archimancy/dev ${result.release} authoring skill at ${result.skillPath}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Skill installation failed.');
    process.exitCode = 1;
  }
} else {
  console.error(usage);
  process.exitCode = 1;
}
