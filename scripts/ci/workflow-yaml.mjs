// Minimal workflow YAML parser shared by CI tests (#573, #1728).
// Kept separate from workflow-pnpm-cache.test.mjs so importing the parser never
// re-runs that test file's assertions multiple times.

function stripComment(text) {
  let single = false;
  let double = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" && !double) single = !single;
    else if (c === '"' && !single) double = !double;
    else if (c === '#' && !single && !double && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text.trimEnd();
}

function unquote(text) {
  if (text.length >= 2 && ((text.startsWith("'") && text.endsWith("'")) || (text.startsWith('"') && text.endsWith('"')))) {
    return text.slice(1, -1);
  }
  return text;
}

function findColon(text) {
  let single = false;
  let double = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" && !double) single = !single;
    else if (c === '"' && !single) double = !double;
    else if (c === ':' && !single && !double) return i;
  }
  return -1;
}

function splitCommas(text) {
  const parts = [];
  let single = false;
  let double = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" && !double) single = !single;
    else if (c === '"' && !single) double = !double;
    else if (c === ',' && !single && !double) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = text.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

// Enough of YAML for these workflows: maps, lists, flow lists, block scalars, comments.
export function parseWorkflowYaml(text) {
  const lines = [];
  text.split(/\n/).forEach((rawLine, index) => {
    const raw = rawLine.replace(/\r$/, '');
    if (!raw.trim()) return;
    const indent = raw.match(/^ */)?.[0].length ?? 0;
    if (raw[indent] === '\t') throw new Error(`line ${index + 1}: tab indent`);
    const content = raw.slice(indent);
    if (content.startsWith('#')) return;
    lines.push({ indent, content, line: index + 1 });
  });

  let i = 0;
  const peek = () => lines[i];

  function parseBlock(parentIndent) {
    const parts = [];
    while (peek() && peek().indent > parentIndent) {
      parts.push(lines[i].content.trim());
      i++;
    }
    return parts.join('\n');
  }

  function parseFlow(text, line) {
    if (!text.startsWith('[') || !text.endsWith(']')) throw new Error(`line ${line}: bad flow sequence ${text}`);
    const inner = text.slice(1, -1).trim();
    if (!inner) return [];
    return splitCommas(inner).map(unquote);
  }

  function assign(map, text, keyIndent, line) {
    const colon = findColon(text);
    if (colon < 0) throw new Error(`line ${line}: expected key: ${text}`);
    const key = unquote(text.slice(0, colon).trim());
    const rest = text.slice(colon + 1).trim();
    if (rest === '|' || rest === '|-' || rest === '|+' || rest === '>' || rest === '>-' || rest === '>+') {
      map[key] = parseBlock(keyIndent);
    } else if (rest === '') {
      map[key] = parseNode(keyIndent + 1);
    } else if (rest.startsWith('[')) {
      map[key] = parseFlow(rest, line);
    } else {
      map[key] = unquote(rest);
    }
  }

  function parseMap(indent) {
    const map = {};
    while (peek() && peek().indent === indent && !peek().content.startsWith('-')) {
      const current = lines[i++];
      assign(map, stripComment(current.content), current.indent, current.line);
    }
    return map;
  }

  function parseSeq(indent) {
    const seq = [];
    while (peek() && peek().indent === indent && peek().content.startsWith('-')) {
      const current = lines[i++];
      const keyIndent = current.indent + 2;
      const item = stripComment(current.content.replace(/^-\s?/, ''));
      if (item === '') {
        seq.push(parseNode(keyIndent));
        continue;
      }
      if (findColon(item) > 0 && !item.startsWith('[') && !item.startsWith("'") && !item.startsWith('"')) {
        const obj = {};
        assign(obj, item, keyIndent, current.line);
        while (peek() && peek().indent === keyIndent && !peek().content.startsWith('-')) {
          const next = lines[i++];
          assign(obj, stripComment(next.content), keyIndent, next.line);
        }
        seq.push(obj);
      } else {
        seq.push(unquote(item));
      }
    }
    return seq;
  }

  function parseNode(minIndent) {
    const next = peek();
    if (!next || next.indent < minIndent) return null;
    if (next.content.startsWith('-')) return parseSeq(next.indent);
    return parseMap(next.indent);
  }

  if (!lines.length) return null;
  const doc = parseMap(lines[0].indent);
  if (i !== lines.length) throw new Error(`line ${lines[i].line}: unconsumed ${lines[i].content}`);
  return doc;
}
