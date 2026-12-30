import type { TranslationService } from '@researchdatabox/portal-ng-common';

export const translationToken = /^@[\w.:-]+$/;

export function visibleTranslation(text: string): string {
  const textOnly = text.replace(/<\/?[a-z][^>]*>|<!--[\s\S]*?-->/gi, ' ').replace(/</g, '&lt;');
  return (
    textOnly.includes('&') ? (new DOMParser().parseFromString(textOnly, 'text/html').body.textContent ?? '') : textOnly
  )
    .replace(/\s+/g, ' ')
    .trim();
}

const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const normalizeKey = (value: string) => fold(value.replace(/^@/, ''));
const exactText = (value: string) => value.trim().toLowerCase();

type Entry = { token: string; text: string; language: string; key: string; words: string };
type Resource = Readonly<Record<string, unknown>>;
type Dictionary = Map<string, { value: string; exact: boolean }>;
export type TranslationIndex = { entries: Entry[]; byToken: Map<string, Entry>; language: string };

function leaf(resource: Resource | undefined, key: string): string | undefined {
  if (!resource) return undefined;
  if (typeof resource[key] === 'string' && Object.hasOwn(resource, key)) return resource[key];
  const parts = key.split('.');
  if (parts.length < 2 || !Object.hasOwn(resource, parts[0])) return undefined;
  const parent = resource[parts[0]];
  return parent && typeof parent === 'object' ? leaf(parent as Resource, parts.slice(1).join('.')) : undefined;
}

export function translationInResource(
  resource: Resource | undefined,
  token: string,
  exact = false
): string | undefined {
  return leaf(resource, token) ?? (exact ? undefined : leaf(resource, token.slice(1)));
}

function* leaves(resource: Resource, prefix = ''): Generator<string> {
  for (const [part, value] of Object.entries(resource)) {
    const path = prefix + part;
    if (typeof value === 'string') yield path;
    else if (value && typeof value === 'object' && !Array.isArray(value)) yield* leaves(value as Resource, path + '.');
  }
}

async function flatten(resource: Resource): Promise<Dictionary> {
  const result: Dictionary = new Map();
  let scanned = 0;
  for (const key of leaves(resource)) {
    const token = key.startsWith('@') ? key : '@' + key;
    const value = leaf(resource, key);
    if (translationToken.test(token) && value !== undefined && (key.startsWith('@') || !result.has(token))) {
      result.set(token, { value, exact: key.startsWith('@') });
    }
    if (++scanned % 400 === 0) await new Promise<void>(resolve => setTimeout(resolve));
  }
  return result;
}

type IndexSource = Pick<TranslationService, 'translationResources' | 'loadTranslationResource'>;

const indices = new WeakMap<IndexSource, Map<string, { expires: number; value: Promise<TranslationIndex> }>>();

export function invalidateTranslationIndex(i18n: IndexSource): void {
  indices.delete(i18n);
}

export function translationIndex(i18n: IndexSource): Promise<TranslationIndex> {
  const source = i18n.translationResources();
  const cache = indices.get(i18n) ?? new Map();
  indices.set(i18n, cache);
  const key = JSON.stringify([source.scope, source.languages]);
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;

  const value = (async () => {
    const resources = await Promise.all(
      source.languages.map(async language => ({
        language,
        resource: (!cached ? source.resource(language) : undefined) ?? (await i18n.loadTranslationResource(language)),
      }))
    );
    const byToken = new Map<string, Entry>();
    const prefixed = new Set<string>();
    for (const { language, resource } of resources) {
      let scanned = 0;
      for (const [token, { value, exact }] of await flatten(resource)) {
        if (!byToken.has(token) || (exact && !prefixed.has(token))) {
          if (exact) prefixed.add(token);
          const text = visibleTranslation(value);
          byToken.set(token, { token, text, language, key: normalizeKey(token), words: fold(text) });
        }
        if (++scanned % 400 === 0) await new Promise<void>(resolve => setTimeout(resolve));
      }
    }
    return { entries: [...byToken.values()], byToken, language: source.languages[0] };
  })();
  cache.delete(key);
  cache.set(key, { expires: Date.now() + 5 * 60_000, value });
  while (cache.size > 3) cache.delete(cache.keys().next().value!);
  void value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  return value;
}

export function searchTranslations(index: TranslationIndex | undefined, input: string) {
  const query = normalizeKey(input.trim());
  if (!query || !index) return { entries: [], count: 0, exact: undefined };
  const exactQuery = exactText(input);
  const groups: Entry[][] = [[], [], [], [], []];
  for (const entry of index.entries) {
    const { key, words } = entry;
    if (words === query && exactText(entry.text) === exactQuery) groups[0].push(entry);
    else if (key === query || words === query) groups[1].push(entry);
    else if (key.startsWith(query) || words.startsWith(query)) groups[2].push(entry);
    else if ((' ' + words).includes(' ' + query) || ('-' + key).includes('-' + query)) groups[3].push(entry);
    else if (key.includes(query) || words.includes(query)) groups[4].push(entry);
  }
  const exact = groups[0].find(entry => entry.language === index.language) ?? groups[0][0];
  if (exact) groups[0] = [exact, ...groups[0].filter(entry => entry !== exact)];
  return {
    count: groups.reduce((total, group) => total + group.length, 0),
    entries: groups.flat().slice(0, 20),
    exact,
  };
}

/** A commit can occur before the lazily loaded search index finishes building. */
export function exactTranslationKey(i18n: IndexSource, input: string, fallback: Resource): string | undefined {
  const query = exactText(input);
  const source = i18n.translationResources?.();
  const resources = [...(source?.languages.map(language => source.resource(language)) ?? []), fallback];
  for (const resource of resources) {
    if (!resource) continue;
    for (const key of leaves(resource)) {
      const token = key.startsWith('@') ? key : '@' + key;
      const value = translationInResource(resource, token);
      if (translationToken.test(token) && value !== undefined && exactText(visibleTranslation(value)) === query)
        return token;
    }
  }
  return undefined;
}
