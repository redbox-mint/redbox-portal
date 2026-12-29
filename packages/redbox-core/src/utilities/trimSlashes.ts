export function trimSlashes(value: string, ends: 'both' | 'trailing'): string {
  let start = 0;
  let end = value.length;
  if (ends === 'both') {
    while (start < end && value[start] === '/') start++;
  }
  while (end > start && value[end - 1] === '/') end--;
  return value.slice(start, end);
}
