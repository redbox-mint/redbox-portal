import {
  buildLineagePaths,
  getJSONPointerByArrayPaths,
  getObjectWithJsonPointer,
  isMatchingLineagePaths,
  isPrefixLineagePaths,
  LineagePaths,
  LineagePathsOptional,
} from '../../src/index.js';

let expect: Chai.ExpectStatic;

before(async () => {
  const chai = await import('chai');
  expect = chai.expect;
});

describe('Naming Helpers: buildLineagePaths', () => {
  it('merges base and more path segments and computes angularComponentsJsonPointer', () => {
    const base: LineagePaths = {
      formConfig: ['root', 'fields'],
      dataModel: ['model', 1],
      angularComponents: ['components', 0],
      layout: ['layouts', 0],
    };
    const more: LineagePaths = {
      formConfig: ['child'],
      dataModel: ['childModel'],
      angularComponents: ['childComp', 'sub'],
      layout: ['childComp-layout'],
    };

    const result = buildLineagePaths(base, more);

    expect(result.formConfig).to.deep.equal(['root', 'fields', 'child']);
    expect(result.dataModel).to.deep.equal(['model', 1, 'childModel']);
    expect(result.angularComponents).to.deep.equal(['components', 0, 'childComp', 'sub']);
    expect(result.angularComponentsJsonPointer).to.equal('/components/0/childComp/sub');
    expect(result.layout).to.deep.equal(['layouts', 0, 'childComp-layout']);
    expect(result.layoutJsonPointer).to.equal('/layouts/0/childComp-layout');
  });

  it('handles undefined inputs by defaulting to empty arrays and empty angularComponentsJsonPointer', () => {
    const result = buildLineagePaths();
    expect(result.formConfig).to.deep.equal([]);
    expect(result.dataModel).to.deep.equal([]);
    expect(result.angularComponents).to.deep.equal([]);
    // JSON Pointer for empty path is an empty string per RFC 6901
    expect(result.angularComponentsJsonPointer).to.equal('');
    expect(result.layout).to.deep.equal([]);
    expect(result.layoutJsonPointer).to.equal('');
  });

  it('returns base when more is undefined and computes angularComponentsJsonPointer from base.angularComponents only', () => {
    const base: LineagePaths = {
      formConfig: ['a'],
      dataModel: ['b'],
      angularComponents: ['x', 1],
      layout: ['x-layout'],
    };
    const result = buildLineagePaths(base);
    expect(result.formConfig).to.deep.equal(['a']);
    expect(result.dataModel).to.deep.equal(['b']);
    expect(result.angularComponents).to.deep.equal(['x', 1]);
    expect(result.angularComponentsJsonPointer).to.equal('/x/1');
    expect(result.layout).to.deep.equal(['x-layout']);
    expect(result.layoutJsonPointer).to.equal('/x-layout');
  });

  it('returns more when base is undefined and computes angularComponentsJsonPointer from more.angularComponents', () => {
    const more: LineagePaths = {
      formConfig: ['cfg'],
      dataModel: ['dm'],
      angularComponents: ['ac', 'leaf'],
      layout: ['ac-layout', 'leaf-layout'],
    };
    const result = buildLineagePaths(undefined as unknown as LineagePaths, more);
    expect(result.formConfig).to.deep.equal(['cfg']);
    expect(result.dataModel).to.deep.equal(['dm']);
    expect(result.angularComponents).to.deep.equal(['ac', 'leaf']);
    expect(result.angularComponentsJsonPointer).to.equal('/ac/leaf');
    expect(result.layout).to.deep.equal(['ac-layout', 'leaf-layout']);
    expect(result.layoutJsonPointer).to.equal('/ac-layout/leaf-layout');
  });

  it('escapes special characters in angularComponents for angularComponentsJsonPointer per RFC 6901', () => {
    const result = buildLineagePaths(undefined as unknown as LineagePaths, {
      formConfig: [],
      dataModel: [],
      angularComponents: ['a/b', 'x~y'],
      layout: ['a/b-layout', 'x~y-layout'],
    });
    // '/' -> '~1', '~' -> '~0'
    expect(result.angularComponentsJsonPointer).to.equal('/a~1b/x~0y');
    expect(result.layout).to.deep.equal(['a/b-layout', 'x~y-layout']);
    expect(result.layoutJsonPointer).to.equal('/a~1b-layout/x~0y-layout');
  });
});

describe('Naming Helpers: getJSONPointerByArrayPaths', () => {
  it('returns a JSON Pointer string for nested segments and array indexes', () => {
    const pointer = getJSONPointerByArrayPaths(['components', 0, 'child']);
    expect(pointer).to.equal('/components/0/child');
  });

  it('escapes special characters per RFC 6901 and handles empty input', () => {
    const escaped = getJSONPointerByArrayPaths(['a/b', 'c~d']);
    expect(escaped).to.equal('/a~1b/c~0d');

    const empty = getJSONPointerByArrayPaths([]);
    expect(empty).to.equal('');
  });
});

describe('Naming Helpers: getObjectWithJsonPointer', () => {
  it('retrieves a reference when given an array of path segments', () => {
    const doc = {
      components: [
        {
          child: {
            value: 42,
          },
        },
      ],
    };

    const ref = getObjectWithJsonPointer(doc, ['components', '0', 'child', 'value']);
    expect(ref.val).to.equal(42);
    expect(ref.key).to.equal('value');
    expect(ref.obj).to.equal(doc.components[0].child);
  });

  it('retrieves a reference when given a JSON Pointer string with escaped tokens', () => {
    const doc = {
      'a/b': {
        'c~d': ['end'],
      },
    };

    const ref = getObjectWithJsonPointer(doc, '/a~1b/c~0d/0');
    expect(ref.val).to.equal('end');
    expect(ref.key).to.equal(0);
    expect(ref.obj).to.equal(doc['a/b']['c~d']);
  });

  it('returns undefined when the pointer string traverses through a non-object intermediate', () => {
    // /a/b/c walks into `1` which is not an object — the underlying library throws NOT_FOUND.
    const doc = { a: { b: 1 } };
    expect(getObjectWithJsonPointer(doc, '/a/b/c')).to.equal(undefined);
  });

  it('returns undefined when the path-segment array traverses through a non-object intermediate', () => {
    const doc = { a: { b: 1 } };
    expect(getObjectWithJsonPointer(doc, ['a', 'b', 'c'])).to.equal(undefined);
  });
});

describe('Naming Helpers: matching lineage paths', () => {
  const isMatchingLineagePathsCases: {
    title: string;
    args: { a: LineagePathsOptional; b: LineagePathsOptional };
    expected: boolean;
  }[] = [
    {
      title: 'exact match',
      args: {
        a: { dataModel: ['one', 'two'], angularComponents: [] },
        b: { dataModel: ['one', 'two'], angularComponents: [] },
      },
      expected: true,
    },
    {
      title: 'no match',
      args: {
        a: { dataModel: ['two'] },
        b: { dataModel: ['one'] },
      },
      expected: false,
    },
    {
      title: 'a has extra',
      args: {
        a: { dataModel: ['one', 'two'], angularComponents: [] },
        b: { dataModel: ['one'], formConfig: ['componentDefinitions', 0] },
      },
      expected: false,
    },
    {
      title: 'matches with extra props',
      args: {
        a: { dataModel: ['one'], angularComponents: [] },
        b: { dataModel: ['one'], formConfig: ['componentDefinitions', 0] },
      },
      expected: true,
    },
    {
      title: 'b has extra',
      args: {
        a: { dataModel: ['one'] },
        b: { dataModel: ['one', 'two'] },
      },
      expected: false,
    },
  ];
  isMatchingLineagePathsCases.forEach(({ title, args, expected }) => {
    it(`${title} returns ${expected} given args ${JSON.stringify(args)}`, () => {
      expect(isMatchingLineagePaths(args.a, args.b)).to.eql(expected);
    });
  });
});
describe('Naming Helpers: prefix lineage paths', () => {
  const isMatchingLineagePathsCases: {
    title: string;
    args: { base: LineagePathsOptional; check: LineagePathsOptional };
    expected: boolean;
  }[] = [
    {
      title: 'exact match',
      args: { base: { dataModel: ['one', 'two'] }, check: { dataModel: ['one', 'two'] } },
      expected: true,
    },
    {
      title: 'no match',
      args: {
        base: { dataModel: ['two'] },
        check: { dataModel: ['one'] },
      },
      expected: false,
    },
    {
      title: 'base has extra',
      args: {
        base: { dataModel: ['one', 'two'] },
        check: { dataModel: ['one'] },
      },
      expected: false,
    },
    {
      title: 'matches with extra props',
      args: {
        base: { dataModel: ['one', 'two'], formConfig: ['componentDefinitions', 0] },
        check: { dataModel: ['one', 'two', 'three'], angularComponents: [] },
      },
      expected: true,
    },
    {
      title: 'check has extra',
      args: {
        base: { dataModel: ['one'] },
        check: { dataModel: ['one', 'two'] },
      },
      expected: true,
    },
    {
      title: 'extra prop',
      args: {
        base: { dataModel: ['one'], angularComponents: [] },
        check: { dataModel: ['one', 'two'] },
      },
      expected: true,
    },
  ];
  isMatchingLineagePathsCases.forEach(({ title, args, expected }) => {
    it(`${title} returns ${expected} given args ${JSON.stringify(args)}`, () => {
      expect(isPrefixLineagePaths(args.base, args.check)).to.eql(expected);
    });
  });
});
