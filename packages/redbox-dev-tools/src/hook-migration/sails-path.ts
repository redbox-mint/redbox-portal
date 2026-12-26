// Self-contained for the generated mongosh script. rc/lib/utils.env strips
// the case-insensitive prefix, splits on "__" and skips empty components.
// Only literal process.env readers in the shipped config use single "_" paths.
export function sailsPath(name: string, direct: string[]) {
  if (!/^sails_/i.test(name)) return [];
  return direct.includes(name) ? name.slice(7).split('_') : name.slice(6).split('__').filter(Boolean);
}
