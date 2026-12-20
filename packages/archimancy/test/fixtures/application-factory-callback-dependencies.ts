// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
function normalizeRecord(value: { readonly id: string; readonly revision: number }) {
  return { id: value.id, revision: value.revision + 1 };
}

function createRecordCoordinator(input: {
  readonly store: { edit(value: { readonly id: string; readonly revision: number }): unknown };
  readonly unsafe: unknown;
}) {
  const coordinator = {
    commit(value: { readonly id: string; readonly revision: number }) {
      // The word this in comments and strings is not a receiver capture.
      const description = 'this callback is source portable';
      if (!description) throw new Error('unreachable');
      return input.store.edit(normalizeRecord(value));
    },
    inspect() {
      return input.unsafe;
    },
  };
  return Object.freeze(coordinator);
}

export function installRecordProjection(
  register: (handler: unknown) => void,
  records: { edit(value: { readonly id: string; readonly revision: number }): unknown },
) {
  const store = {
    edit(value: { readonly id: string; readonly revision: number }) {
      return records.edit(value);
    },
  };
  const coordinator = createRecordCoordinator({ store, unsafe: register });
  function commitRecord(value: { readonly id: string; readonly revision: number }) {
    return coordinator.commit(value);
  }
  async function projectRecord(value: { readonly id: string; readonly revision: number }) {
    return commitRecord(value);
  }
  register(projectRecord);
}

export function installDynamicProjection(register: (handler: unknown) => void, records: unknown) {
  const coordinator = createRecordCoordinator({ store: records as never, unsafe: register });
  async function projectDynamic(value: { readonly action: string }) {
    return Reflect.get(coordinator, value.action)(value);
  }
  register(projectDynamic);
}

export function installMutableProjection(register: (handler: unknown) => void) {
  let prefix = 'mutable';
  function mutableHelper(value: string) {
    prefix = value;
    return prefix;
  }
  async function projectMutable(value: string) {
    return mutableHelper(value);
  }
  register(projectMutable);
}

function createMutableCoordinator(input: {
  readonly store: { edit(value: string): unknown };
}) {
  const coordinator = {
    commit(value: string) {
      return input.store.edit(value);
    },
  };
  return coordinator;
}

export function installMutableCoordinator(
  register: (handler: unknown) => void,
  records: { edit(value: string): unknown },
) {
  const coordinator = createMutableCoordinator({ store: records });
  async function projectMutableCoordinator(value: string) {
    return coordinator.commit(value);
  }
  register(projectMutableCoordinator);
}

function createThisCoordinator(input: { readonly seed: string }) {
  const coordinator = {
    bare(_value: string) {
      return input.seed ? this : undefined;
    },
    alias(_value: string) {
      // biome-ignore lint/complexity/noUselessThisAlias: exercises receiver alias rejection.
      const receiver = this;
      return receiver;
    },
    nested(_value: string) {
      return (() => this)();
    },
    property(_value: string) {
      return this.bare;
    },
    computed(_value: string) {
      const member = 'bare';
      return this[member];
    },
  };
  return Object.freeze(coordinator);
}

export function installThisProjection(register: (handler: unknown) => void) {
  const coordinator = createThisCoordinator({ seed: 'fixed' });
  async function projectBareThis(value: string) {
    return coordinator.bare(value);
  }
  async function projectAliasedThis(value: string) {
    return coordinator.alias(value);
  }
  async function projectNestedThis(value: string) {
    return coordinator.nested(value);
  }
  async function projectPropertyThis(value: string) {
    return coordinator.property(value);
  }
  async function projectComputedThis(value: string) {
    return coordinator.computed(value);
  }
  register(projectBareThis);
  register(projectAliasedThis);
  register(projectNestedThis);
  register(projectPropertyThis);
  register(projectComputedThis);
}

export function installFrozenMutation(
  register: (handler: unknown) => void,
  records: { edit(value: { readonly id: string; readonly revision: number }): unknown },
) {
  const store = {
    edit(value: { readonly id: string; readonly revision: number }) {
      return records.edit(value);
    },
  };
  const coordinator = createRecordCoordinator({ store, unsafe: register });
  async function projectFrozenMutation(value: { readonly id: string; readonly revision: number }) {
    (coordinator as { commit(value: { readonly id: string; readonly revision: number }): unknown }).commit = () => value;
    return coordinator.commit(value);
  }
  register(projectFrozenMutation);
}
