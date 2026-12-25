#!/usr/bin/env node
'use strict';

// Offline, opt-in cleanup. A generated banner alone never authorizes deletion.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Treat the entire manifest as untrusted input. Snapshot validated values before any I/O.
function validatedCandidates(manifest) {
  if (!manifest || !Object.hasOwn(manifest, 'files') || !Array.isArray(manifest.files)) {
    throw new Error('Invalid generated-file manifest');
  }
  const seen = new Set();
  const candidates = [];
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        !['file', 'generatedHeader', 'tracked', 'sha256'].every(key => Object.hasOwn(entry, key))) {
      throw new Error('Invalid generated-file manifest entry');
    }
    const { file, generatedHeader, tracked, sha256 } = entry;
    if (typeof generatedHeader !== 'boolean' || typeof tracked !== 'boolean') {
      throw new Error('Invalid generated-file manifest flags');
    }
    if (typeof file !== 'string' || path.posix.normalize(file) !== file ||
        !/^(?:api\/(?:controllers|services|policies|middleware|responses|form-config|models)\/(?:[\w-]+(?:\.[\w-]+)*\/)*|config\/)[\w-]+(?:\.[\w-]+)*\.js$/.test(file)) {
      throw new Error('Invalid generated-file manifest path');
    }
    // Reject case aliases even on case-sensitive staging filesystems.
    const key = file.toLowerCase();
    if (seen.has(key)) throw new Error('Duplicate generated-file manifest path');
    seen.add(key);
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error('Invalid generated-file digest');
    }
    if (generatedHeader === true && tracked === false) candidates.push({ file, sha256 });
  }
  return candidates;
}

async function reconcile(appPath, manifest, apply = false) {
  const candidates = validatedCandidates(manifest);
  const root = await fs.realpath(appPath);
  const results = [];
  for (const entry of candidates) {
    const file = path.join(root, entry.file);
    let state = 'missing';
    try {
      const stat = await fs.lstat(file);
      // Reject symlinks in every path component, including parent directories.
      if (!stat.isFile() || await fs.realpath(file) !== file) state = 'preserved';
      else {
        const digest = createHash('sha256').update(await fs.readFile(file)).digest('hex');
        state = digest === entry.sha256 ? 'exact' : 'preserved';
        if (state === 'exact' && apply === true) {
          await fs.unlink(file);
          state = 'removed';
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    results.push({ file: entry.file, state });
  }
  return results;
}

module.exports = { reconcile };
if (require.main === module) {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const positional = args.filter(value => value !== '--apply');
  if (positional.length !== 2 || args.some(value => value.startsWith('--') && value !== '--apply')) {
    console.error('Usage: node retire-v5-shims.cjs <application-directory> <trusted-generated-file-manifest.json> [--apply]');
    process.exitCode = 2;
  } else {
    fs.readFile(positional[1], 'utf8')
      .then(JSON.parse)
      .then(manifest => reconcile(positional[0], manifest, apply))
      .then(results => {
        console.log(JSON.stringify({ apply, results }, null, 2));
        if (results.some(result => result.state === 'preserved')) process.exitCode = 2;
      })
      .catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
