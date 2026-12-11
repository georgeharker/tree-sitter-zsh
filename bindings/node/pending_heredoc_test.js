const assert = require('node:assert/strict');
const {test} = require('node:test');
const Parser = require('tree-sitter');
const language = require('.');

function parser() {
  const result = new Parser();
  result.setLanguage(language);
  return result;
}

const valid = [
  ['two', 'cat <<A <<B\none\nA\ntwo\nB\nprint AFTER\n', 2],
  ['three', 'cat <<A <<B <<C\none\nA\ntwo\nB\nthree\nC\nprint AFTER\n', 3],
  ['empty', 'cat <<A <<B\nA\nB\nprint AFTER\n', 2],
  ['raw first', 'cat <<\'A\' <<B\n$x ${y}\nA\n$x ${y}\nB\nprint AFTER\n', 2],
  ['raw second', 'cat <<A <<"B"\n$x ${y}\nA\n$x ${y}\nB\nprint AFTER\n', 2],
  ['mixed quotes', 'cat <<A <<E\'N\'D\n$x ${y}\nA\n$x ${y}\nEND\nprint AFTER\n', 2],
  ['tabs', 'cat <<-A <<-B\n\tone\n\tA\n\ttwo\n\tB\nprint AFTER\n', 2],
  ['interleaved redirects', 'cat <<A >out <<B 2>err\none\nA\ntwo\nB\nprint AFTER\n', 2],
  ['pipeline tail', 'cat <<A <<B | cat\none\nA\ntwo\nB\nprint AFTER\n', 2],
  ['two pipeline commands', 'cat <<A | cat <<B\none\nA\ntwo\nB\nprint AFTER\n', 2],
  ['logical commands', 'cat <<A && cat <<B\none\nA\ntwo\nB\nprint AFTER\n', 2],
  ['three pipeline commands', 'cat <<A | cat <<B | cat <<C\none\nA\ntwo\nB\nthree\nC\nprint AFTER\n', 3],
  ['nested scopes', 'cat <<OUT\n$(cat <<A <<B\none\nA\ntwo\nB\n)\nOUT\nprint AFTER\n', 3],
  ['ordinary middle pipeline', 'cat <<A | cat | cat <<B\none\nA\ntwo\nB\nprint AFTER\n', 2],
  ['file redirect before later declaration', 'cat <<A | cat >out <<B\none\nA\ntwo\nB\nprint AFTER\n', 2],
  ['compound pipeline body', 'cat <<A | { cat; } <<B\none\nA\ntwo\nB\nprint AFTER\n', 2],
];

const examples = Object.fromEntries(valid.map(([name, source]) => [name, source]));

for (const [name, source, count] of valid) {
  test(`pending heredocs preserve every declaration, body and end: ${name}`, () => {
    const root = parser().parse(source).rootNode;
    assert.equal(root.hasError, false);
    for (const kind of ['heredoc_start', 'heredoc_body', 'heredoc_end']) {
      assert.equal(root.descendantsOfType(kind).length, count, kind);
    }
    assert.equal(root.namedChildren.at(-1).text, 'print AFTER');
    if (name === 'file redirect before later declaration') {
      assert.equal(root.descendantsOfType('file_redirect')[0].text, '>out');
    }
    if (name === 'compound pipeline body') {
      assert.equal(root.descendantsOfType('compound_statement')[0].text, '{ cat; }');
    }
    if (name.startsWith('raw ')) {
      const bodies = root.descendantsOfType('heredoc_body');
      const rawIndex = name === 'raw first' ? 0 : 1;
      assert.equal(bodies[rawIndex].descendantsOfType('variable_ref').length, 0);
      assert.equal(bodies[rawIndex].descendantsOfType('expansion').length, 0);
      assert.equal(bodies[1 - rawIndex].descendantsOfType('variable_ref').length, 1);
      assert.equal(bodies[1 - rawIndex].descendantsOfType('expansion').length, 1);
    }
  });
}

// Missing ends are completeness errors even where zsh -n permits EOF.
for (const [name, source] of [['missing final', 'cat <<A <<B\none\nA\ntwo\n'],
  ['missing first', 'cat <<A <<B\none\nB\n'],
  ['unclosed quote', 'cat <<\'A <<B\none\nA\ntwo\nB\n'],
  ['partial end marker', 'cat <<A <<B\none\nA\ntwo\nBtail\n'],
  ['single missing end', 'cat <<A\none\n'],
  ['single unclosed quote', 'cat <<\'A\none\nA\n'],
  ['space before ordinary end', 'cat <<A <<B\none\n A\ntwo\nB\n'],
  ['space before dash end', 'cat <<-A <<-B\none\nA\ntwo\n B\n'],
  ['missing later pipeline end', 'cat <<A | cat | cat <<B\none\nA\ntwo\n'],
  ['missing end after file redirect', 'cat <<A | cat >out <<B\none\nA\ntwo\n'],
  ['missing end after compound body', 'cat <<A | { cat; } <<B\none\nA\ntwo\n'],
]) {
  test(`heredoc completeness remains explicit: ${name}`,
    () => {
      assert.equal(parser().parse(source).rootNode.hasError, true);
    });
}

function manyDocuments(count) {
  const names = Array.from({length: count}, (_, i) => `A${i}`);
  return `cat ${names.map(name => `<<${name}`).join(' ')}\n` + names.map(name => `body\n${name}\n`).join('') +
         'print AFTER\n';
}

test('large pending queues retain all bodies or report overflow', () => {
  const p = parser();
  for (const count of [40, 80, 150]) {
    const root = p.parse(manyDocuments(count)).rootNode;
    if (count <= 80) {
      assert.equal(root.hasError, false);
    }
    if (!root.hasError) {
      assert.equal(root.descendantsOfType('heredoc_body').length, count);
      assert.equal(root.descendantsOfType('heredoc_end').length, count);
      assert.equal(root.namedChildren.at(-1).text, 'print AFTER');
    }
  }
  assert.equal(p.parse(examples.two).rootNode.hasError, false);
});

function shape(node) {
  return [
    node.type, node.startIndex, node.endIndex, node.startPosition, node.endPosition, node.isNamed, node.isMissing,
    node.hasError, node.children.map((child, i) => [node.fieldNameForChild(i), shape(child)]),
  ];
}

function endPoint(source) {
  const lines = source.split('\n');
  return {row: lines.length - 1, column: lines.at(-1).length};
}

test('heredoc edits restore full scanner state after quote changes and overflow', () => {
  const p = parser();
  let source = examples.two;
  let tree = p.parse(source);
  for (const next of [examples['raw first'], examples['raw second'], examples['nested scopes'],
    examples['ordinary middle pipeline'], examples['file redirect before later declaration'],
    examples['compound pipeline body'], manyDocuments(80), manyDocuments(150), manyDocuments(40),
    examples.empty, examples.two]) {
    tree.edit({
      startIndex: 0,
      oldEndIndex: source.length,
      newEndIndex: next.length,
      startPosition: {row: 0, column: 0},
      oldEndPosition: endPoint(source),
      newEndPosition: endPoint(next),
    });
    tree = p.parse(next, tree);
    assert.deepEqual(shape(tree.rootNode), shape(parser().parse(next).rootNode));
    source = next;
  }
});
