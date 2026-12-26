const { expect } = require('chai');
const loadTs = require('../support/load-ts.cjs');
const completionModule = loadTs(module, '../../src/completion');

describe('completion scripts', () => {
  for (const shell of ['bash', 'zsh', 'fish', 'powershell']) {
    it('offers form migration flags in ' + shell, () => {
      const script = completionModule.generateCompletionScript(shell);
      for (const option of ['core-version', 'directory', 'hook-name', 'migrate-hook', 'v4-base', 'env-names', 'live-inventory', 'records', 'record-scenarios', 'diagnostic-shadow', 'apply', 'verify', 'cutover', 'evidence', 'only', 'presentation', 'integration']) expect(script).to.include(option);
      const lines = script.split('\n').filter((line: string) => line.includes('migrate-form-config')).join('\n');
      for (const flag of ['report-json', 'report-md', 'overrides', 'helpers', 'accept-weakened-validation']) {
        expect(lines).to.include((shell === 'fish' ? '-l ' : '--') + flag);
      }
    });
  }

  it('should generate bash completion script', () => {
    const script = completionModule.generateCompletionScript('bash');
    expect(script).to.contain('complete -F _redbox_dev_tools_completion redbox-dev-tools');
    expect(script).to.contain('migrate-form-config');
    expect(script).to.contain('form-component');
  });

  it('should generate zsh completion script', () => {
    const script = completionModule.generateCompletionScript('zsh');
    expect(script).to.contain('#compdef redbox-dev-tools');
    expect(script).to.contain('bashcompinit');
  });

  it('should generate fish completion script', () => {
    const script = completionModule.generateCompletionScript('fish');
    expect(script).to.contain('complete -c $__rbhk_cmd');
    expect(script).to.contain('migrate-form-config');
  });

  it('should generate powershell completion script', () => {
    const script = completionModule.generateCompletionScript('powershell');
    expect(script).to.contain('Register-ArgumentCompleter');
    expect(script).to.contain('redbox-dev-tools');
  });

  it('should generate powershell completion script for pwsh alias', () => {
    const script = completionModule.generateCompletionScript('pwsh');
    expect(script).to.contain('Register-ArgumentCompleter');
  });

  it('should throw for unsupported shell', () => {
    expect(() => completionModule.generateCompletionScript('unknown-shell')).to.throw("Unsupported shell 'unknown-shell'");
  });
});
