// Neutral complete-name module dependencies; the unsuffixed helper is unrelated.
export function helper(value: string) {
  return value + '-wrong';
}
function helper$(value: string) {
  return value + '-helper';
}
function $(value: string) {
  return value + '-lone';
}
class $Box$ {
  read(value: string) { return value + '-box'; }
}
export function handler$(value: string) {
  return new $Box$().read($(helper$(value)));
}
