import * as fs from 'node:fs';
import * as path from 'node:path';

// Use the portal shipped alongside this CLI, never the user's working directory.
// The compiled CLI carries the same inventory when installed from npm.
const bundle = path.join(__dirname, 'bootstrap-seeds.json');
function portalSeeds() {
  const root = path.resolve(__dirname, '../../../../bootstrap-data');
  function files(dir: string) {
    return fs.readdirSync(path.join(root, dir)).filter(file => file.endsWith('.json')).sort();
  }
  function read(dir: string, file: string) {
    return JSON.parse(fs.readFileSync(path.join(root, dir, file), 'utf8'));
  }
  const namedQueries = Object.fromEntries(files('namedqueries').map(file => [file, read('namedqueries', file)]));
  const vocabularies: Record<string, string> = Object.create(null);
  for (const file of files('vocabularies')) {
    const slug = read('vocabularies', file).slug;
    if (typeof slug === 'string') vocabularies[slug] = file;
  }
  return { namedQueries, reports: files('reports'), vocabularies, vocabularyFiles: files('vocabularies') };
}

if (require.main === module) fs.writeFileSync(bundle, JSON.stringify(portalSeeds()) + '\n');

export const seeds: ReturnType<typeof portalSeeds> = __filename.endsWith('.ts')
  ? portalSeeds() : JSON.parse(fs.readFileSync(bundle, 'utf8'));
