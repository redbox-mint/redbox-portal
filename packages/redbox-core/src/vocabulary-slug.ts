export const vocabularySlug = (value: string): string => value
  .toLowerCase()
  .trim()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .replace(/-\d{6,}$/g, '')
  .replace(/^-+|-+$/g, '')
  .replace(/--+/g, '-');
