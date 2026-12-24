import { atomicWrite, checkMigrationPaths } from './form-config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { inspect, labels, formGraph, ModuleInfo } from '../hook-migration/scanner';
import type * as TS from 'typescript';
import type { Command } from 'commander';

type Counts = Record<string, number>;
const counts = (): Counts => Object.create(null);
function add(target: Counts, key: string, n = 1) {
  target[key] = (target[key] ?? 0) + n;
}
function merge(target: Counts, source: Counts) {
  for (const [key, n] of Object.entries(source)) add(target, key, n);
}

const excluded = new Set(['node_modules', 'dist', 'coverage', 'build', 'test', 'tests']);
const script = /\.[cm]?[jt]s$/;
export function audit(roots: string[], redact = false, inputs?: string[]) {
  const ts: typeof TS = require('typescript');
  const label = labels(redact);
  const inventory = counts(), errors = counts(), unique = counts(), expanded = counts();
  const details: string[] = [];
  const literalHashes = new Set<string>();
  const hashes = new Set<string>();
  const report = { inventory, unique, expanded, errors, ...(redact ? {} : { details }) };
  for (const root of [...new Set(roots.map(r => path.resolve(r)))].sort()) {
    inputs?.push(root);
    const modules = new Map<string, ModuleInfo>();
    const issue = (file: string, code: string) => {
      add(errors, code);
      if (!redact) details.push(code + ' ' + path.join(root, file));
    };
    function walk(dir: string) {
      let entries: string[];
      try { entries = fs.readdirSync(path.join(root, dir)).sort(); }
      catch { issue(dir, 'load'); return; }
      for (const entry of entries) {
        if (entry.startsWith('.') || excluded.has(entry)) continue;
        const file = dir ? dir + '/' + entry : entry;
        const absolute = path.join(root, file);
        try {
          const stat = fs.lstatSync(absolute);
          if (stat.isDirectory()) { walk(file); continue; }
          if (!stat.isFile()) continue;
          inputs?.push(absolute);
          if (file.startsWith('views/')) add(inventory, 'views');
          if (file.endsWith('.scss')) add(inventory, 'scss');
          if (!script.test(file) && !/\.(ejs|html|hbs|txt|tpl|scss|json|lodash|md)$/.test(file)) continue;
          if (/lock\.json$/.test(file)) continue;
          const source = fs.readFileSync(absolute);
          if (file === 'package.json') {
            add(inventory, 'packages');
            try {
              const pkg = JSON.parse(source.toString());
              for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
                add(inventory, section, Object.keys(pkg[section] ?? {}).length);
              }
            } catch { issue(file, 'packageParse'); }
          }
          for (const marker of ['<%', '${']) if (source.includes(marker)) add(inventory, 'templates.' + marker);
          if (!script.test(file) || file.endsWith('.d.ts')) continue;
          if (/^config\/[^/]+\.js$/.test(file)) add(inventory, 'legacyConfig');
          if (/^api\/controllers\//.test(file)) add(inventory, 'controllers');
          if (/^api\/services\//.test(file)) {
            add(inventory, 'services');
            add(inventory, 'service.' + label('service', path.basename(file, path.extname(file))));
          }
          const info = inspect(ts, file, source, label, code => issue(file, code));
          modules.set(file, info);
          if (/^index\.[jt]s$/.test(file)) {
            add(inventory, 'indexes');
            add(inventory, 'indexAssignments', info.patterns.indexAssignments ?? 0);
            add(inventory, 'indexMutationCalls', info.patterns.indexMutationCalls ?? 0);
          }
        } catch { issue(file, 'load'); }
      }
    }
    walk('');
    add(inventory, 'hooks');
    const { forms, targets, edges, candidates, unattached } = formGraph(modules, issue);
    // Count literals by their source bytes, independently of the mutated form's hash.
    for (const info of modules.values()) {
      for (const [target, patterns] of info.literals) {
        const roots = targets.get(target);
        if (!roots) continue;
        const key = info.hash + target;
        if (!literalHashes.has(key)) merge(unique, patterns);
        literalHashes.add(key);
        for (const form of roots) merge(expanded, patterns);
      }
    }
    const usage = new Map<string, number>();
    function expand(pending: string[], seen = new Set<string>()) {
      while (pending.length) {
        const file = pending.pop()!;
        if (seen.has(file)) continue;
        seen.add(file);
        candidates.add(file);
        usage.set(file, (usage.get(file) ?? 0) + 1);
        merge(expanded, modules.get(file)!.patterns);
        pending.push(...edges.get(file)!);
      }
    }
    for (const form of forms) expand([form]);
    expand([...unattached], new Set(usage.keys()));
    add(inventory, 'registeredFormModules', forms.size);
    for (const file of candidates) {
      const info = modules.get(file)!;
      const role = forms.has(file) ? 'registered' : !usage.has(file) ? 'unreferenced'
        : usage.get(file)! > 1 ? 'sharedFragments' : 'fragments';
      add(inventory, role);
      if (!redact) details.push(role + ' ' + path.join(root, file));
      if (hashes.has(info.hash)) { add(inventory, 'duplicateFiles'); continue; }
      hashes.add(info.hash);
      merge(unique, info.patterns);
    }
  }
  inventory.uniqueFiles = hashes.size;
  return report;
}

function markdown(report: ReturnType<typeof audit>) {
  const lines = ['# ReDBox migration audit'];
  for (const [section, values] of Object.entries(report)) {
    lines.push('', '## ' + section, '');
    if (Array.isArray(values)) lines.push(...values.map(v => '- ' + v));
    else for (const [name, count] of Object.entries(values)) lines.push('- ' + name + ': ' + count);
  }
  return lines.join('\n') + '\n';
}

export function registerAudit(program: Command) {
  const command = program.command('migrate-audit [hooks...]')
    .description('Statically inventory legacy hooks and their form dependencies')
    .option('--redact', 'Return only allowlisted labels and anonymous counters')
    .option('--output-json <path>', 'Write a JSON report')
    .option('--output-md <path>', 'Write a Markdown report')
    .action((hooks: string[], options) => {
      process.stdout.on('error', (error: NodeJS.ErrnoException) => {
        process.exitCode = 1;
        if (error.code !== 'EPIPE') process.stderr.write('Migration audit output failed.\n');
      });
      try {
        const globals = program.opts();
        // Check every occurrence before Commander can hide a swallowed flag behind a later value.
        const args = process.argv.slice(2);
        const paths = ['--root', '--core-types-root', '--angular-root', '--output-json', '--output-md'];
        for (const [i, arg] of args.entries()) {
          if (arg === '--') break;
          if (paths.some(flag => arg === flag ? args[i + 1]?.startsWith('--') : arg.startsWith(flag + '=--'))) {
            command.error('Invalid migration audit arguments.');
          }
        }
        const outputs = [options.outputJson, options.outputMd].filter(Boolean).map(file => path.resolve(file));
        const inputs = outputs.length && !globals.dryRun ? [] : undefined;
        const report = audit(hooks.length ? hooks : [globals.root ?? '.'], options.redact, inputs);
        if (globals.dryRun) {
          if (options.outputJson) process.stdout.write(JSON.stringify(report, null, 2) + '\n');
          if (options.outputMd || !options.outputJson) process.stdout.write(markdown(report));
          return;
        }
        if (inputs) {
          for (const output of outputs) {
            // Preserve the audit requirement that report directories already exist.
            fs.realpathSync(path.dirname(output));
            if (fs.lstatSync(output, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('Symlink destination');
          }
          checkMigrationPaths(outputs, inputs);
        }
        if (options.outputJson) atomicWrite(path.resolve(options.outputJson), JSON.stringify(report, null, 2) + '\n');
        if (options.outputMd) atomicWrite(path.resolve(options.outputMd), markdown(report));
        if (!options.outputJson && !options.outputMd) process.stdout.write(markdown(report));
      } catch {
        console.error('Migration audit failed. Check input and output permissions.');
        process.exitCode = 1;
      }
    });
  // Malformed global options can prevent Commander from reaching the audit command.
  const args = process.argv.slice(2);
  if (args.includes('--redact') && args.includes(command.name())) {
    const writeErr = () => process.stderr.write('Invalid migration audit arguments.\n');
    for (const parser of [program, ...program.commands]) parser.configureOutput({ writeErr });
  }
}
