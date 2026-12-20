export function installFirst(register: (handler: unknown) => void) {
  const first = 'first';
  async function projectRecord() {
    return first;
  }
  register(projectRecord);
}

export function installSecond(register: (handler: unknown) => void) {
  const second = 'second';
  async function projectRecord() {
    return second;
  }
  register(projectRecord);
}
