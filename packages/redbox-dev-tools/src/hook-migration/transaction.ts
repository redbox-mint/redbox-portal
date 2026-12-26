import * as fs from 'node:fs';
import * as path from 'node:path';
import { hash, json, publish, safePath } from './files';
import { managed } from './manifest';

export type Change = { file: string; before?: string; after?: string | Buffer; mode: number; private?: boolean };

function current(file: string) {
  const stat = fs.lstatSync(safePath(file), { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Unsafe destination');
  return hash(fs.readFileSync(file));
}

export function applyInProgress(to: string, out: string) {
  return fs.existsSync(lockPath(to)) || fs.existsSync(path.join(out, 'journal.json'));
}

export function lockPath(to: string) {
  return safePath(path.join(path.dirname(to), '.redbox-apply-' + hash(to) + '.lock'));
}

export function commitChanges(to: string, out: string, changes: Change[]) {
  const journal = safePath(path.join(out, 'journal.json'));
  if (fs.existsSync(journal)) throw Error('Unfinished journal. Inspect backups before retrying.');
  const stage = fs.mkdtempSync(path.join(out, '.stage-'));
  const applied: Array<() => void> = [];
  let preserve = false;
  try {
    const entries = changes.map(({ file, before, after, mode, private: report }, i) => {
      if (report ? !['summary.json', 'manifest.json'].includes(file) : !managed(file))
        throw Error('Unmanaged destination');
      const target = safePath(path.join(report ? out : to, file));
      if (current(target) !== before) throw Error('Destination changed during migration');
      const backup = path.join(stage, i + '.old'),
        staged = path.join(stage, i + '.new');
      if (before) fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
      if (after !== undefined) {
        fs.writeFileSync(staged, after, { flag: 'wx', mode });
        fs.chmodSync(staged, mode);
      }
      return { target, backup, staged, before, after: after === undefined ? undefined : hash(after), mode };
    });
    publish(out, { 'journal.json': json({ version: 1, entries }) });
    for (const { target, before, after, backup, staged, mode } of entries) {
      if (
        current(target) !== before ||
        (after && current(staged) !== after) ||
        (before && (current(backup) !== before || (fs.statSync(target).mode & 0o777) !== mode))
      )
        throw Error('Stale destination during publish');
      if (before) fs.unlinkSync(target);
      applied.push(() => {
        const present = current(target);
        if (present && present !== after) throw Error('Concurrent edit during rollback');
        if (present) fs.unlinkSync(target);
        if (before) {
          if (current(backup) !== before) throw Error('Backup changed during rollback');
          fs.copyFileSync(backup, target, fs.constants.COPYFILE_EXCL);
        }
      });
      if (after) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(staged, safePath(target), fs.constants.COPYFILE_EXCL);
      }
    }
    fs.unlinkSync(journal);
  } catch (error) {
    for (const restore of applied.reverse()) {
      try {
        restore();
      } catch {
        preserve = true;
      }
    }
    if (preserve) throw Error('Rollback incomplete. Inspect journal.json and backups.');
    fs.rmSync(journal, { force: true });
    throw error;
  } finally {
    if (!preserve) fs.rmSync(stage, { recursive: true, force: true });
  }
}
