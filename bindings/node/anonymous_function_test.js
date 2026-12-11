const assert = require('node:assert/strict');
const {test} = require('node:test');
const {existsSync, readFileSync} = require('node:fs');
const {join} = require('node:path');
const Parser = require('tree-sitter');
const language = require('.');

function parse(source) {
  const parser = new Parser();
  parser.setLanguage(language);
  return parser.parse(source).rootNode;
}

function assertSpan(node, type, source, text, start = source.indexOf(text)) {
  assert.ok(node, `missing ${type}: ${text}`);
  assert.equal(node.type, type);
  assert.equal(node.text, text);
  assert.equal(node.startIndex, start);
  assert.equal(node.endIndex, start + text.length);
}

const localsPath = join(__dirname, '../../nvim-queries/zsh/locals.scm');
// Neovim queries belong to source checkouts and are omitted from npm packages.
test('nvim anonymous scopes exclude invocation arguments and retain named scopes', {skip: !existsSync(localsPath)},
  () => {
    const query = new Parser.Query(language, readFileSync(localsPath, 'utf8'));
    for (const [source,
      expected] of [['() { local value=inside; } outside', '{ local value=inside; }'],
        ['function named { local value=inside; }', 'function named { local value=inside; }'],
      ]) {
      const root = parse(source);
      assert.equal(root.hasError, false);
      const scopes = query.captures(root).filter(capture => capture.name === 'local.scope');
      assert.equal(scopes.length, 1);
      assert.equal(scopes[0].node.text, expected);
    }
  });

// Syntax fixtures adapted from zsh 5.9 Test/C04funcdef.ztst:245-249.
// https://github.com/zsh-users/zsh/blob/zsh-5.9/Test/C04funcdef.ztst
test('upstream zsh anonymous invocations retain arguments and following commands', () => {
  const source = [
    '() { print This has arguments $*; } of all sorts; print After the function',
    'function { print More stuff $*; } and why not; print Yet more',
  ].join('\n');
  const root = parse(source);
  assert.equal(root.hasError, false);
  assert.deepEqual(root.namedChildren.map(node => node.type), [
    'function_definition',
    'command',
    'function_definition',
    'command',
  ]);
  const [first, afterFirst, second, afterSecond] = root.namedChildren;
  assert.deepEqual(first.childrenForFieldName('argument').map(node => node.text), ['of', 'all', 'sorts']);
  assert.deepEqual(second.childrenForFieldName('argument').map(node => node.text), ['and', 'why', 'not']);
  assertSpan(afterFirst, 'command', source, 'print After the function');
  assertSpan(afterSecond, 'command', source, 'print Yet more');
});

// Both are direct syntax-error fixtures from zsh 5.9 Test/A01grammar.ztst.
// Their expected execution status is not used as the syntax oracle.
for (const source of ['! | true', 'if true;\n  :\nfi']) {
  test(`upstream malformed syntax is rejected: ${JSON.stringify(source)}`,
    () => {
      assert.equal(parse(source).hasError, true);
    });
}

for (const header of ['()', 'function', 'function ()']) {
  test(`${header} owns anonymous invocation arguments outside its body`, () => {
    const source = `${header} { print -r -- "$1"; } one`;
    const root = parse(source);
    assert.equal(root.hasError, false);
    assert.equal(root.namedChildCount, 1);
    const fn = root.namedChildren[0];
    assert.equal(fn.type, 'function_definition');
    assert.equal(fn.childForFieldName('name'), null);
    assertSpan(fn.childForFieldName('body'), 'compound_statement', source, '{ print -r -- "$1"; }');
    const args = fn.childrenForFieldName('argument');
    assert.equal(args.length, 1);
    assertSpan(args[0], 'word', source, 'one');
  });
}

for (const [body, type] of [['( : )', 'subshell'],
  ['[[ -n foo ]]', 'test_command'],
  ['if true; then :; fi', 'if_statement'],
]) {
  test(`anonymous ${type} bodies retain their invocation argument`, () => {
    const source = `() ${body} one`;
    const root = parse(source);
    assert.equal(root.hasError, false);
    assert.equal(root.namedChildCount, 1);
    const fn = root.namedChildren[0];
    assertSpan(fn.childForFieldName('body'), type, source, body);
    const args = fn.childrenForFieldName('argument');
    assert.equal(args.length, 1);
    assertSpan(args[0], 'word', source, 'one');
    assert.ok(args[0].startIndex >= fn.childForFieldName('body').endIndex);
  });
}

// Minimized from zsh 5.9 Test/A04redirect.ztst:549-560.
test('upstream mixed anonymous redirects preserve argument and destination roles', () => {
  const source = '() { print $1 $2; } <input1 Shirley >output1 dude\nprint after';
  const root = parse(source);
  assert.equal(root.hasError, false);
  const fn = root.namedChildren[0];
  const args = fn.childrenForFieldName('argument');
  assert.deepEqual(args.map(node => node.text), ['Shirley', 'dude']);
  for (const arg of args) {
    assertSpan(arg, 'word', source, arg.text);
  }
  const redirects = fn.childrenForFieldName('redirect');
  assert.deepEqual(redirects.map(node => node.text), ['<input1', '>output1']);
  for (const [index, word] of ['input1', 'output1'].entries()) {
    const destinations = redirects[index].childrenForFieldName('destination');
    assert.equal(destinations.length, 1);
    assertSpan(destinations[0], 'word', source, word);
  }
  assert.equal(fn.endIndex, source.indexOf('\n'));
  assertSpan(root.namedChildren[1], 'command', source, 'print after');
});

test('anonymous invocation expansions retain argument and executable ownership', () => {
  const source = '() { :; } "two words" $value $(print three)';
  const root = parse(source);
  assert.equal(root.hasError, false);
  const fn = root.namedChildren[0];
  const body = fn.childForFieldName('body');
  assertSpan(body, 'compound_statement', source, '{ :; }');
  const args = fn.childrenForFieldName('argument');
  assert.equal(args.length, 3);
  assertSpan(args[0], 'string', source, '"two words"');
  assertSpan(args[1], 'variable_ref', source, '$value');
  assertSpan(args[2], 'command_substitution', source, '$(print three)');
  assert.equal(args[2].parent.id, fn.id);
  assert.ok(args[2].startIndex >= body.endIndex);
  const command = args[2].namedChildren[0];
  assertSpan(command, 'command', source, 'print three');
  assertSpan(command.childForFieldName('name'), 'command_name', source, 'print');
});

for (const source of ['() { :; } one >out two',
  '() { :; } >out one',
  '() { :; } one 2>out two',
  '() { :; } one {fd}>out two',
]) {
  test(`anonymous redirects retain a single destination: ${source}`, () => {
    const root = parse(source);
    assert.equal(root.hasError, false);
    const fn = root.namedChildren[0];
    const args = fn.childrenForFieldName('argument');
    assert.deepEqual(args.map(node => node.text), source.includes('two') ? ['one', 'two'] : ['one']);
    for (const arg of args) {
      assertSpan(arg, 'word', source, arg.text);
    }
    const redirects = fn.childrenForFieldName('redirect');
    assert.equal(redirects.length, 1);
    const redirectText = source.includes('{fd}') ? '{fd}>out' : source.includes('2>') ? '2>out' : '>out';
    assertSpan(redirects[0], 'file_redirect', source, redirectText);
    const destinations = redirects[0].childrenForFieldName('destination');
    assert.equal(destinations.length, 1);
    assertSpan(destinations[0], 'word', source, 'out');
    const descriptor = redirects[0].childForFieldName('descriptor');
    if (source.includes('{fd}')) {
      assertSpan(descriptor, 'file_descriptor', source, '{fd}>');
    } else if (source.includes('2>')) {
      assertSpan(descriptor, 'file_descriptor', source, '2');
    } else {
      assert.equal(descriptor, null);
    }
  });
}

for (const redirect of ['>&-', '{fd}>&-']) {
  test(`anonymous descriptor closure keeps its following argument: ${redirect}`, () => {
    const source = `() { :; } ${redirect} one`;
    const root = parse(source);
    assert.equal(root.hasError, false);
    const fn = root.namedChildren[0];
    assert.equal(fn.type, 'function_definition');
    assertSpan(fn.childrenForFieldName('argument')[0], 'word', source, 'one');
    const destination = fn.childForFieldName('redirect');
    assertSpan(destination, 'file_redirect', source, redirect);
    assert.deepEqual(destination.childrenForFieldName('destination'), []);
  });
}

test('anonymous invocations retain alternating arguments and redirects before a newline', () => {
  const source = '() { :; } one >a two <b three >>c four\nprint next';
  const root = parse(source);
  assert.equal(root.hasError, false);
  const fn = root.namedChildren[0];
  assert.equal(fn.type, 'function_definition');
  assert.deepEqual(fn.childrenForFieldName('argument').map(node => node.text), ['one', 'two', 'three', 'four']);
  const redirects = fn.childrenForFieldName('redirect');
  assert.equal(redirects.length, 3);
  for (const [index, destination] of ['a', 'b', 'c'].entries()) {
    assert.deepEqual(redirects[index].childrenForFieldName('destination').map(node => node.text), [destination]);
  }
  assert.equal(fn.endIndex, source.indexOf('\n'));
  assertSpan(root.namedChildren[1], 'command', source, 'print next');
});

test('anonymous invocations own multiple redirects without arguments', () => {
  const source = 'function { :; } <input >output\nprint next';
  const root = parse(source);
  assert.equal(root.hasError, false);
  const fn = root.namedChildren[0];
  assert.equal(fn.type, 'function_definition');
  assert.deepEqual(fn.childrenForFieldName('argument'), []);
  assert.deepEqual(fn.childrenForFieldName('redirect').map(node => node.text), ['<input', '>output']);
  assertSpan(root.namedChildren[1], 'command', source, 'print next');
});

for (const separator of ['\n', '; ', ' | ', ' && ', ' & ']) {
  test(`anonymous arguments end at ${JSON.stringify(separator)}`, () => {
    const source = `() { :; } one${separator}print next`;
    const root = parse(source);
    assert.equal(root.hasError, false);
    const fn = root.descendantsOfType('function_definition')[0];
    assert.equal(fn.endIndex, source.indexOf('one') + 3);
    assert.deepEqual(fn.childrenForFieldName('argument').map(node => node.text), ['one']);
    const next = root.descendantsOfType('command').find(node => node.text === 'print next');
    assertSpan(next.childForFieldName('name'), 'command_name', source, 'print');
    assert.ok(next.startIndex > fn.endIndex);
  });
}

test('an anonymous invocation retains a keyword argument within an enclosing conditional', () => {
  const source = 'if true; then () { :; } fi; fi';
  const root = parse(source);
  assert.equal(root.hasError, false);
  const fn = root.descendantsOfType('function_definition')[0];
  const args = fn.childrenForFieldName('argument');
  assert.equal(args.length, 1);
  assertSpan(args[0], 'word', source, 'fi', source.indexOf(' fi;') + 1);
});

test('named functions retain their names and reject trailing invocation arguments', () => {
  for (const header of ['f()', 'function f', 'function f g ()']) {
    const source = `${header} { :; }`;
    const root = parse(source);
    assert.equal(root.hasError, false);
    const fn = root.namedChildren[0];
    assert.equal(fn.childForFieldName('name').text, 'f');
    assert.deepEqual(fn.childrenForFieldName('argument'), []);
    assert.equal(parse(`${source} one`).hasError, true);
  }
});

function shape(node) {
  return {
    type: node.type,
    start: node.startIndex,
    end: node.endIndex,
    startPosition: node.startPosition,
    endPosition: node.endPosition,
    named: node.isNamed,
    missing: node.isMissing,
    error: node.hasError,
    children: node.children.map((child, index) => [node.fieldNameForChild(index), shape(child)]),
  };
}

test('anonymous invocation edits match fresh trees including fields and spans', () => {
  const parser = new Parser();
  parser.setLanguage(language);
  let source = '() { :; }';
  let tree = parser.parse(source);
  const histories = [
    '() { :; } one',
    '() { :; } "one"',
    '() { :; } >out one',
    '() { :; } one >out two',
    '() { :; } one\nprint next',
    'function { :; } one\nprint next',
    'function () { :; } one\nprint next',
    'f() { :; }\nprint next',
    '() { :; }\nprint next',
  ];
  function point(text, offset) {
    const lines = text.slice(0, offset).split('\n');
    return {row: lines.length - 1, column: lines.at(-1).length};
  }
  for (const next of histories) {
    let start = 0;
    let suffix = 0;
    while (start < Math.min(source.length, next.length) && source[start] === next[start]) {
      start++;
    }
    while (suffix < Math.min(source.length, next.length) - start && source.at(-1 - suffix) === next.at(-1 - suffix)) {
      suffix++;
    }
    const oldEnd = source.length - suffix;
    const newEnd = next.length - suffix;
    tree.edit({
      startIndex: start,
      oldEndIndex: oldEnd,
      newEndIndex: newEnd,
      startPosition: point(source, start),
      oldEndPosition: point(source, oldEnd),
      newEndPosition: point(next, newEnd),
    });
    tree = parser.parse(next, tree);
    const freshParser = new Parser();
    freshParser.setLanguage(language);
    const fresh = freshParser.parse(next);
    assert.equal(fresh.rootNode.hasError, false, next);
    assert.deepEqual(shape(tree.rootNode), shape(fresh.rootNode), next);
    source = next;
  }
});
