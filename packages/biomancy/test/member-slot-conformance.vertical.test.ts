import { describe, it } from 'vitest';
import { applicationLocalCallbackConformance, applicationMemberSlotConformance } from '@archimancy/runtime/member-slot-conformance';
import { createLocalMemberSlotProvider, localMemberSlotProvider } from '../src/member-slot.js';

const provider = createLocalMemberSlotProvider<{ readonly module: string }>();
applicationMemberSlotConformance({ describe, it }, (compatibilityId, initial) => provider.create({ compatibilityId, initial }), 'in-process');
applicationLocalCallbackConformance({ describe, it }, localMemberSlotProvider);
