const assert = require('node:assert/strict');
const {readFileSync, statSync} = require('node:fs');

function parserMetrics(path) {
  const source = readFileSync(path, 'utf8');
  const table = source.split('static const TSParseActionEntry ts_parse_actions[] = {')[1]?.split('\n};')[0];
  assert.ok(table, 'Generated action table format changed');
  let actionEntries = 0;
  let maxActionIndex = 0;
  for (const match of table.matchAll(/^\s*\[(\d+)\]\s*=\s*\{\.entry\s*=\s*\{\.count\s*=\s*(\d+)/gm)) {
    const index = Number(match[1]);
    maxActionIndex = Math.max(maxActionIndex, index);
    // Each indexed header is followed by count action payload entries.
    actionEntries = Math.max(actionEntries, index + Number(match[2]) + 1);
  }
  assert.ok(actionEntries > 0, 'No action entries found');
  const constants = {};
  for (const name of ['STATE_COUNT', 'LARGE_STATE_COUNT', 'SYMBOL_COUNT', 'TOKEN_COUNT', 'EXTERNAL_TOKEN_COUNT']) {
    const value = Number(source.match(new RegExp(`^#define ${name} (\\d+)$`, 'm'))?.[1]);
    assert.ok(Number.isInteger(value) && value > 0, `Missing ${name}`);
    constants[name] = value;
  }
  return {
    ...constants,
    maxActionIndex,
    actionEntries,
    actionHeadroom: 65536 - actionEntries,
    sourceBytes: statSync(path).size,
  };
}

module.exports = {parserMetrics};
