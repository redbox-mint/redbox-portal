// Keep the first server render synchronous and load Marked only on demand.
export function getMarkdownParser(): (value: string) => string {
  const { parse } = require('./marked-parser.cjs') as { parse: (value: string) => string };
  return parse;
}

export async function loadMarkdownParser(): Promise<void> {
  getMarkdownParser();
}
