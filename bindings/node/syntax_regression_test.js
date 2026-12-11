const assert = require('node:assert/strict');
const {test} = require('node:test');
const Parser = require('tree-sitter');

function parse(source) {
  const parser = new Parser();
  parser.setLanguage(require('.'));
  return parser.parse(source).rootNode;
}

for (const operator of ['&&', '||']) {
  test(`logical ${operator} groups outside a multi-command pipeline`, () => {
    const root = parse(`a | b | c ${operator} d\n`);
    assert.equal(root.hasError, false);
    const list = root.namedChildren[0];
    assert.equal(list.type, 'list');
    assert.deepEqual(list.namedChildren.map(node => node.type), ['pipeline', 'command']);
    assert.deepEqual(list.namedChildren[0].namedChildren.map(node => node.text), ['a', 'b', 'c']);
    assert.equal(list.namedChildren[1].text, 'd');
  });
}

for (const source of ['print -r -- ${x///}', 'print -r -- ${x//}', 'print -r -- ${x/}']) {
  test(`empty substitution patterns: ${source}`, () => {
    const root = parse(source);
    assert.equal(root.hasError, false);
    const expansion = root.descendantsOfType('expansion_pattern');
    assert.equal(expansion.length, 1);
    assert.equal(expansion[0].childForFieldName('name').text, 'x');
    assert.equal(expansion[0].childForFieldName('pattern'), null);
  });
}

for (const pattern of ['(#i)foo', '(#b)a(#B)b', '(#i)foo*']) {
  test(`inline flags with literal patterns: ${pattern}`, () => {
    const root = parse(`print -r -- ${pattern}; print after`);
    assert.equal(root.hasError, false);
    assert.equal(root.namedChildCount, 2);
    const glob = root.descendantsOfType('glob_pattern');
    assert.equal(glob.length, 1);
    assert.equal(glob[0].text, pattern);
    assert.equal(root.namedChildren[1].text, 'print after');
  });
}

test('spaces separate adjacent flagged glob arguments', () => {
  const root = parse('print -r -- (#i)foo (#b)a(#B)b');
  assert.equal(root.hasError, false);
  assert.deepEqual(root.namedChildren[0].childrenForFieldName('argument').map(node => node.text), [
    '-r',
    '--',
    '(#i)foo',
    '(#b)a(#B)b',
  ]);
});

// Minimized from Konomanoasa's extended_patterns corpus. Mid-pattern flags
// must not absorb a separate argument after a grouped glob.
test('a flagged argument stays separate from a preceding grouped pattern', () => {
  const root = parse('print ^(a|b) (#i)a');
  assert.equal(root.hasError, false);
  assert.deepEqual(root.namedChildren[0].childrenForFieldName('argument').map(node => node.text), [
    '^(a|b)',
    '(#i)a',
  ]);
});

for (const source of ['a | b | )', 'print -r -- ${x///', 'print -r -- (#i)foo | )']) {
  test(`malformed continuation remains an error: ${source}`, () => {
    assert.equal(parse(source).hasError, true);
  });
}

for (const [prefix, body, suffix] of [['', '{reply=($REPLY)}', ''],
  ['N', '{reply=($(print -r -- "$REPLY"))}', 'D'],
  ['', '{ print -r -- \'}\'; reply=($REPLY); }', 'N'],
]) {
  test(`brace qualifier owns its entire executable body: ${prefix}${body}${suffix}`, () => {
    const qualifier = `(${prefix}e${body}${suffix})`;
    const root = parse(`print -r -- *${qualifier}; print after`);
    assert.equal(root.hasError, false);
    assert.equal(root.namedChildCount, 2);
    const nodes = root.descendantsOfType('zsh_glob_qualifier');
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0].text, qualifier);
    assert.equal(nodes[0].childForFieldName('body').text, body);
    const assignments = nodes[0].descendantsOfType('variable_assignment');
    assert.equal(assignments.length, 1);
    assert.ok(assignments[0].text.startsWith('reply=('));
    assert.equal(root.namedChildren[1].text, 'print after');
  });
}

for (const source of ['print -r -- *(e{reply=($REPLY))',
  'print -r -- *(e{reply=($REPLY)}',
  'print -r -- *(e{reply=($REPLY)))',
  'print -r -- *(e{ : ))',
]) {
  test(`unclosed executable qualifier remains an error: ${source}`,
    () => {
      assert.equal(parse(source).hasError, true);
    });
}

for (const code of ['case $REPLY in x) reply=(a);; esac',
  'if true; then reply=(a); else reply=(b); fi',
  '() { :; } one; reply=($REPLY)',
  '{ print -r -- \'}\'; }; reply=($(print -r -- x))',
]) {
  test(`qualifier code shares command syntax without changing braces: ${code}`, () => {
    const root = parse(`print -r -- *(e{${code}}); print after`);
    assert.equal(root.hasError, false);
    const body = root.descendantsOfType('zsh_glob_qualifier')[0].childForFieldName('body');
    assert.equal(body.text, `{${code}}`);
    assert.equal(body.firstChild.type, '{');
    assert.equal(body.lastChild.type, '}');
    assert.equal(root.namedChildren.at(-1).text, 'print after');
  });
}
