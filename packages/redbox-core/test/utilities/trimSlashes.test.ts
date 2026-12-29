import assert from 'node:assert/strict';
import { trimSlashes } from '../../src/utilities/trimSlashes';

describe('trimSlashes', () => {
  it('removes only the requested boundary slashes', () => {
    for (const [input, both, trailing] of [
      ['', '', ''],
      ['///', '', ''],
      ['//a//b///', 'a//b', '//a//b'],
      ['https://host/a//b/', 'https://host/a//b', 'https://host/a//b'],
      [' /a/ ', ' /a/ ', ' /a/ '],
    ]) {
      assert.equal(trimSlashes(input, 'both'), both);
      assert.equal(trimSlashes(input, 'trailing'), trailing);
    }
  });

  it('preserves a long internal slash run', () => {
    const input = 'a' + '/'.repeat(100_000) + 'b';
    assert.equal(trimSlashes(input, 'both'), input);
    assert.equal(trimSlashes(input, 'trailing'), input);
  });
});
