// Neutral immutable factory specialization fixture; no provider effects.
function $create$($input$: { $store$: { get(key: string): string }; a: string; a$b: string; unsafe: unknown }) {
  const $result$ = {
    get(key: string) {
      return $input$.$store$.get(key) + $input$.a$b;
    },
    unsafe() {
      return $input$.unsafe;
    },
  };
  return Object.freeze($result$);
}

export function install(register: (callback: unknown) => void, $store$: { get(key: string): string }) {
  const $coordinator$ = $create$({ $store$: $store$, a: 'unused-branch', a$b: '-suffix', unsafe: register });
  function $handler$(key: string) {
    return $coordinator$.get(key);
  }
  register($handler$);
}
