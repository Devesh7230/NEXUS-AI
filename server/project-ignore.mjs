const insensitive = process.platform === 'win32';
const fold = value => insensitive ? value.toLowerCase() : value;
const star = Symbol('star');

function tokenized(pattern) {
  const tokens = [];
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === '\\' && index + 1 < pattern.length) tokens.push(pattern[++index]);
    else if (char === '*') {
      if (tokens.at(-1) !== star) tokens.push(star);
    } else if (char === '?') tokens.push(null);
    else if (char === '[') {
      const end = pattern.indexOf(']', index + 1);
      if (end > index + 1) {
        const chars = pattern.slice(index + 1, end);
        const invert = /^[!^]/.test(chars);
        const list = invert ? chars.slice(1) : chars;
        tokens.push({list, invert});
        index = end;
      } else tokens.push(char);
    } else tokens.push(char);
  }
  return tokens;
}

function inClass({list, invert}, char) {
  let found = false;
  for (let index = 0; index < list.length; index++) {
    if (index + 2 < list.length && list[index + 1] === '-') {
      found ||= char >= list[index] && char <= list[index + 2];
      index += 2;
    } else found ||= char === list[index];
  }
  return found !== invert;
}

// Match wildcards without regular-expression backtracking on project-controlled patterns.
function segmentMatcher(pattern) {
  const tokens = tokenized(pattern);
  if (tokens.every(token => typeof token === 'string')) {
    const literal = tokens.join('');
    return text => text === literal;
  }
  return text => {
    let row = new Uint8Array(text.length + 1);
    row[0] = 1;
    for (const token of tokens) {
      const next = new Uint8Array(row.length);
      if (token === star) {
        next[0] = row[0];
        for (let offset = 1; offset < row.length; offset++) next[offset] = row[offset] || next[offset - 1];
      } else {
        for (let offset = 1; offset < row.length; offset++) {
          const char = text[offset - 1];
          next[offset] = row[offset - 1] && (token === null || (typeof token === 'object' ? inClass(token, char) : token === char));
        }
      }
      row = next;
    }
    return Boolean(row[text.length]);
  };
}

function pathMatcher(pattern, anchored) {
  const segments = pattern.split('/');
  if (!anchored && segments.length === 1) {
    const match = segmentMatcher(pattern);
    return parts => match(parts.at(-1));
  }
  const matchers = segments.map(segment => segment === '**' ? null : segmentMatcher(segment));
  return parts => {
    let row = new Uint8Array(parts.length + 1);
    row[0] = 1;
    for (const [index, match] of matchers.entries()) {
      const next = new Uint8Array(row.length);
      if (!match) {
        // Trailing /** matches descendants, excluding the directory itself.
        if (index < matchers.length - 1) next[0] = row[0];
        for (let offset = 1; offset < row.length; offset++) {
          next[offset] = next[offset - 1] || row[offset - 1] || (index < matchers.length - 1 && row[offset]);
        }
      } else {
        for (let offset = 1; offset < row.length; offset++) next[offset] = row[offset - 1] && match(parts[offset - 1]);
      }
      row = next;
    }
    return Boolean(row[parts.length]);
  };
}

export function parseIgnore(text, baseDepth) {
  return text.split(/\r?\n/).flatMap(original => {
    let pattern = original.replace(/(?<!\\) +$/, '');
    if (!pattern || pattern.startsWith('#')) return [];
    const negated = pattern.startsWith('!');
    if (negated) pattern = pattern.slice(1);
    const anchored = pattern.startsWith('/');
    if (anchored) pattern = pattern.slice(1);
    const directoryOnly = pattern.endsWith('/');
    if (directoryOnly) pattern = pattern.slice(0, -1);
    if (!pattern) return [];
    return [{baseDepth, negated, directoryOnly, match: pathMatcher(fold(pattern), anchored)}];
  });
}

export function ignored(rules, parts, directory) {
  const folded = parts.map(fold);
  let result = false;
  for (const rule of rules) {
    if ((!rule.directoryOnly || directory) && rule.match(folded.slice(rule.baseDepth))) result = !rule.negated;
  }
  return result;
}
