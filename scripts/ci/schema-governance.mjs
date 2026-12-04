// Phase 4 D1 Schema Governance guardrails: enforces naming, typing, STRICT, PK, FK-index,
// no-rigid-CHECK, anti-micro-table, and migration syntax safety rules in CI hygiene.

export const GOVERNANCE_FROM_MIGRATION = 88;
export const ANTI_MICRO_TABLE_FROM_MIGRATION = 90;
export const IDENTITY_COLUMNS_FROM_MIGRATION = 94;
export const ALLOWED_MICRO_TABLES = new Set(['kv_state', 'job_leases', 'rate_counters']);
export const FORBIDDEN_COLUMN_NAMES = new Set(['grp', 'chat', 'sourceGroup', 'userId', 't', 'time', 'created']);
export const MICRO_TABLE_SUFFIX = /(_meta|_counters|_quota|_hits|_lease|_leases|_views|_blocks|_marks|_seen|_backfill|_models|_watch|_visits)$/i;
export const SNAKE_CASE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

const CONSTRAINT_START = /^(?:CONSTRAINT\s+(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|\w+)\s+)?(PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i;
const COL_CONSTRAINT_KW = new Set([
  'CONSTRAINT', 'PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'CHECK',
  'DEFAULT', 'COLLATE', 'REFERENCES', 'GENERATED', 'AS',
]);
const SCHEMA_ALLOW = /--\s*schema-check-allow:\s*\S/;

/** Unquotes a SQLite identifier ("name", `name`, [name], or bare name). */
function unquoteIdent(raw) {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith('`') && s.endsWith('`'))) {
    return s.slice(1, -1).replace(/""/g, '"').replace(/``/g, '`');
  }
  if (s.startsWith('[') && s.endsWith(']')) return s.slice(1, -1);
  return s;
}

/** Counts 1-based line number at `offset` in `text`. */
function lineAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Strips SQL comments while preserving newlines (so offsets keep exact 1-based line numbers),
 * and returns the 1-based line numbers containing `-- schema-check-allow: <reason>`.
 */
function stripCommentsAndCollectAllows(sql) {
  const allowLines = new Set();
  const out = [];
  let i = 0;
  let line = 1;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Single-quoted string literal
    if (ch === "'") {
      out.push(ch);
      i++;
      while (i < n) {
        const c = sql[i];
        out.push(c);
        if (c === '\n') line++;
        if (c === "'" && sql[i + 1] === "'") {
          out.push("'");
          i += 2;
          continue;
        }
        i++;
        if (c === "'") break;
      }
      continue;
    }

    // Double-quoted or backtick-quoted identifier
    if (ch === '"' || ch === '`') {
      const q = ch;
      out.push(ch);
      i++;
      while (i < n) {
        const c = sql[i];
        out.push(c);
        if (c === '\n') line++;
        if (c === q && sql[i + 1] === q) {
          out.push(q);
          i += 2;
          continue;
        }
        i++;
        if (c === q) break;
      }
      continue;
    }

    // Line comment -- ...
    if (ch === '-' && next === '-') {
      const start = i;
      while (i < n && sql[i] !== '\n') i++;
      const comment = sql.slice(start, i);
      if (SCHEMA_ALLOW.test(comment)) allowLines.add(line);
      out.push(' '.repeat(i - start));
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      out.push('  ');
      i += 2;
      while (i < n) {
        if (sql[i] === '*' && sql[i + 1] === '/') {
          out.push('  ');
          i += 2;
          break;
        }
        if (sql[i] === '\n') {
          out.push('\n');
          line++;
        } else {
          out.push(' ');
        }
        i++;
      }
      continue;
    }

    out.push(ch);
    if (ch === '\n') line++;
    i++;
  }

  return { stripped: out.join(''), allowLines };
}

/** Finds matching `)` for the `(` at `openIdx` (skipping quoted literals/identifiers). */
function findMatchingParen(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i++;
      while (i < text.length) {
        if (text[i] === ch) {
          if (text[i + 1] === ch) { i += 2; continue; }
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Splits `body` on top-level commas (outside quotes and nested parentheses), returning `{ text, start, end }`. */
function splitTopLevelCommas(body, baseOffset = 0) {
  const parts = [];
  let depth = 0;
  let itemStart = 0;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i++;
      while (i < body.length) {
        if (body[i] === ch) {
          if (body[i + 1] === ch) { i += 2; continue; }
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      const raw = body.slice(itemStart, i);
      const leadingWs = raw.match(/^\s*/)[0].length;
      const trailingWs = raw.match(/\s*$/)[0].length;
      const trimmed = raw.trim();
      if (trimmed) {
        parts.push({
          text: trimmed,
          start: baseOffset + itemStart + leadingWs,
          end: baseOffset + i - trailingWs,
        });
      }
      itemStart = i + 1;
    }
  }

  const raw = body.slice(itemStart);
  const leadingWs = raw.match(/^\s*/)[0].length;
  const trailingWs = raw.match(/\s*$/)[0].length;
  const trimmed = raw.trim();
  if (trimmed) {
    parts.push({
      text: trimmed,
      start: baseOffset + itemStart + leadingWs,
      end: baseOffset + body.length - trailingWs,
    });
  }
  return parts;
}

/**
 * Splits `stripped` into top-level SQL statements by `;` outside quotes, parens,
 * and `CREATE TRIGGER ... BEGIN ... END;` blocks.
 */
function splitStatements(stripped) {
  const stmts = [];
  let depth = 0;
  let stmtStart = 0;
  let inTrigger = false;
  let triggerCaseDepth = 0;
  let triggerBeginSeen = false;

  const isIdentChar = c => c !== undefined && /[a-zA-Z0-9_$]/.test(c);

  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i++;
      while (i < stripped.length) {
        if (stripped[i] === ch) {
          if (stripped[i + 1] === ch) { i += 2; continue; }
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '(') { depth++; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); continue; }

    if (depth === 0 && /[a-zA-Z]/.test(ch) && !isIdentChar(stripped[i - 1])) {
      let j = i;
      while (j < stripped.length && isIdentChar(stripped[j])) j++;
      const word = stripped.slice(i, j).toUpperCase();
      if (!inTrigger && word === 'CREATE') {
        const lookahead = stripped.slice(i, i + 48).toUpperCase();
        if (/^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/.test(lookahead)) {
          inTrigger = true;
          triggerCaseDepth = 0;
          triggerBeginSeen = false;
        }
      } else if (inTrigger) {
        if (word === 'BEGIN') triggerBeginSeen = true;
        else if (word === 'CASE') triggerCaseDepth++;
        else if (word === 'END') {
          if (triggerCaseDepth > 0) triggerCaseDepth--;
          else if (triggerBeginSeen) {
            // Wait for the trailing `;`
            inTrigger = false;
            triggerBeginSeen = false;
          }
        }
      }
      i = j - 1;
      continue;
    }

    if (ch === ';' && depth === 0 && !inTrigger) {
      const raw = stripped.slice(stmtStart, i);
      const leadingWs = raw.match(/^\s*/)[0].length;
      const trimmed = raw.trim();
      if (trimmed) {
        stmts.push({
          text: trimmed,
          start: stmtStart + leadingWs,
          end: i,
        });
      }
      stmtStart = i + 1;
    }
  }

  const tail = stripped.slice(stmtStart);
  const leadingWs = tail.match(/^\s*/)[0].length;
  const trimmed = tail.trim();
  if (trimmed) {
    stmts.push({
      text: trimmed,
      start: stmtStart + leadingWs,
      end: stripped.length,
    });
  }
  return stmts;
}

/** Reads an identifier token (possibly quoted) from `text` at `idx`. */
function readIdent(text, idx) {
  let i = idx;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (i >= text.length) return null;
  const ch = text[i];
  if (ch === '"' || ch === '`' || ch === '[') {
    const endCh = ch === '[' ? ']' : ch;
    let j = i + 1;
    while (j < text.length) {
      if (text[j] === endCh) {
        if (endCh !== ']' && text[j + 1] === endCh) { j += 2; continue; }
        j++;
        break;
      }
      j++;
    }
    return { name: unquoteIdent(text.slice(i, j)), next: j };
  }
  const m = /^[a-zA-Z_][a-zA-Z0-9_$]*/.exec(text.slice(i));
  if (!m) return null;
  return { name: m[0], next: i + m[0].length };
}

/** Parses index or key column list inside `(...)`, returning plain column names (or null for expressions). */
function parseColumnList(inner) {
  const parts = splitTopLevelCommas(inner, 0);
  const cols = [];
  for (const part of parts) {
    const ident = readIdent(part.text, 0);
    if (!ident) return null;
    const rest = part.text.slice(ident.next).trim();
    // Allow optional COLLATE / ASC / DESC after column name, reject function calls or complex expressions
    if (rest && !/^(?:COLLATE\s+\w+\s*)?(?:ASC|DESC)?$/i.test(rest)) return null;
    cols.push(ident.name);
  }
  return cols;
}

/** Masks `'...'` string literals inside `expr` with spaces so SQL keywords inside strings are ignored. */
function maskSingleQuotedStrings(expr) {
  let out = '';
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "'") {
      out += "'";
      i++;
      while (i < expr.length) {
        const c = expr[i];
        out += c === '\n' ? '\n' : ' ';
        if (c === "'" && expr[i + 1] === "'") {
          out += ' ';
          i += 2;
          continue;
        }
        if (c === "'") {
          out = out.slice(0, -1) + "'";
          break;
        }
        i++;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

/** Checks a CHECK(...) constraint expression for rigid `IN (...)` lists other than boolean `IN (0, 1)`. */
function checkRigidInConstraints({ file, stripped, allowLines, checkExpr, checkStart, checkEnd, itemStart }) {
  const problems = [];
  const masked = maskSingleQuotedStrings(checkExpr);
  const inRe = /\b(?:NOT\s+)?IN\s*\(/gi;
  let m;
  while ((m = inRe.exec(masked)) !== null) {
    const openIdx = masked.indexOf('(', m.index);
    const closeIdx = findMatchingParen(checkExpr, openIdx);
    if (closeIdx < 0) continue;
    const inner = checkExpr.slice(openIdx + 1, closeIdx);
    const items = splitTopLevelCommas(inner, 0).map(p => p.text);
    const isBoolean = items.length === 2
      && ((items[0] === '0' && items[1] === '1') || (items[0] === '1' && items[1] === '0'));
    if (isBoolean) continue;

    const itemLine = lineAt(stripped, itemStart ?? checkStart);
    const startLine = lineAt(stripped, checkStart);
    const endLine = lineAt(stripped, checkEnd);
    const minLine = Math.min(itemLine, startLine) - 1;
    let allowed = false;
    for (let ln = minLine; ln <= endLine; ln++) {
      if (allowLines.has(ln)) { allowed = true; break; }
    }
    if (!allowed) {
      problems.push(
        `${file}:${startLine}: rigid CHECK(... IN (...)) constraint is forbidden (only boolean IN (0, 1) allowed, or annotate with -- schema-check-allow: <reason>)`,
      );
    }
  }
  return problems;
}

/** Checks all `CHECK (...)` expressions inside `fragment` (at `parenDepth === 0` of `fragment`). */
function scanChecksInFragment({ file, stripped, allowLines, fragment, baseOffset, itemStart }) {
  const problems = [];
  let depth = 0;
  for (let i = 0; i < fragment.length; i++) {
    const ch = fragment[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i++;
      while (i < fragment.length) {
        if (fragment[i] === ch) {
          if (fragment[i + 1] === ch) { i += 2; continue; }
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '(') { depth++; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0 && /[a-zA-Z]/.test(ch) && (i === 0 || !/[a-zA-Z0-9_$]/.test(fragment[i - 1]))) {
      const match = /^CHECK\s*\(/i.exec(fragment.slice(i));
      if (match) {
        const openIdx = i + match[0].length - 1;
        const closeIdx = findMatchingParen(fragment, openIdx);
        if (closeIdx > openIdx) {
          const checkExpr = fragment.slice(openIdx + 1, closeIdx);
          problems.push(...checkRigidInConstraints({
            file,
            stripped,
            allowLines,
            checkExpr,
            checkStart: baseOffset + i,
            checkEnd: baseOffset + closeIdx,
            itemStart,
          }));
          i = closeIdx;
          continue;
        }
      }
    }
  }
  return problems;
}

/** Extracts `REFERENCES <table>[(<cols...>)]` at paren depth 0 of `fragment`, skipping quoted strings/idents. */
function parseReferencesTarget(fragment) {
  let depth = 0;
  for (let i = 0; i < fragment.length; i++) {
    const ch = fragment[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i++;
      while (i < fragment.length) {
        if (fragment[i] === ch) {
          if (fragment[i + 1] === ch) { i += 2; continue; }
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '(') { depth++; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0 && /[a-zA-Z]/.test(ch) && (i === 0 || !/[a-zA-Z0-9_$]/.test(fragment[i - 1]))) {
      const m = /^REFERENCES\b/i.exec(fragment.slice(i));
      if (!m) continue;
      const tblIdent = readIdent(fragment, i + m[0].length);
      if (!tblIdent) return null;
      let j = tblIdent.next;
      while (j < fragment.length && /\s/.test(fragment[j])) j++;
      let cols = null;
      if (fragment[j] === '(') {
        const closeIdx = findMatchingParen(fragment, j);
        if (closeIdx > j) {
          cols = parseColumnList(fragment.slice(j + 1, closeIdx));
        }
      }
      return { table: tblIdent.name, cols };
    }
  }
  return null;
}

/** Returns true when a parsed REFERENCES target is `users(id)`. */
function referencesUsersId(ref) {
  return Boolean(
    ref
    && ref.table.toLowerCase() === 'users'
    && ref.cols?.length === 1
    && ref.cols[0].toLowerCase() === 'id',
  );
}

/** Validates column naming & type hygiene rules for migrations >= 0088 (and identity split >= 0094). */
function checkColumnHygiene({ file, tableName, colName, colType, line, migrationNum, allowLines, isRebuild = false }) {
  const problems = [];
  if (FORBIDDEN_COLUMN_NAMES.has(colName)) {
    problems.push(`${file}:${line}: ${tableName}.${colName}: ambiguous column name "${colName}" is forbidden`);
  } else if (!SNAKE_CASE.test(colName)) {
    problems.push(`${file}:${line}: ${tableName}.${colName}: column name must be snake_case (no camelCase or uppercase)`);
  }

  if (colName === 'group_id' && colType !== 'INTEGER') {
    problems.push(`${file}:${line}: ${tableName}.group_id: group_id ${colType || 'untyped'} is forbidden (real group IDs must be INTEGER, hashed group tags must be group_hash TEXT)`);
  } else if (migrationNum >= IDENTITY_COLUMNS_FROM_MIGRATION && colName === 'qq_id' && colType !== 'INTEGER') {
    problems.push(`${file}:${line}: ${tableName}.qq_id: qq_id must be INTEGER (found ${colType || 'untyped'})`);
  } else if (migrationNum >= IDENTITY_COLUMNS_FROM_MIGRATION && colName === 'user_id' && colType !== 'TEXT') {
    problems.push(`${file}:${line}: ${tableName}.user_id: user_id ${colType || 'untyped'} is forbidden (use qq_id INTEGER for QQ numeric IDs, or user_id TEXT REFERENCES users(id) for site account IDs)`);
  } else if (colName === 'lease_until' || colName === 'expires_at') {
    if (colType !== 'INTEGER') {
      problems.push(`${file}:${line}: ${tableName}.${colName}: ${colName} must be INTEGER (found ${colType || 'untyped'})`);
    }
  } else if (colName === 'created_at' || colName === 'updated_at' || colName.endsWith('_at')) {
    const allowedRebuildType = isRebuild && allowLines && (allowLines.has(line) || allowLines.has(line - 1));
    if (colType !== 'TEXT' && !allowedRebuildType) {
      problems.push(`${file}:${line}: ${tableName}.${colName}: timestamp column ${colName} must be TEXT (UTC ISO-8601, found ${colType || 'untyped'})`);
    }
  } else if (colName === 'day' || colName === 'week') {
    if (colType !== 'TEXT') {
      problems.push(`${file}:${line}: ${tableName}.${colName}: ${colName} must be TEXT (found ${colType || 'untyped'})`);
    }
  }

  return problems;
}

/** Parses one column definition `colName [type] [constraints...]`. */
function parseColumnDef(part) {
  const ident = readIdent(part.text, 0);
  if (!ident) return null;
  const colName = ident.name;
  const rest = part.text.slice(ident.next);
  const restOffset = part.start + ident.next;

  let colType = '';
  let constraintStr = rest;
  let constraintOffset = restOffset;
  const typeMatch = /^\s*([a-zA-Z][a-zA-Z0-9_]*)/.exec(rest);
  if (typeMatch && !COL_CONSTRAINT_KW.has(typeMatch[1].toUpperCase())) {
    colType = typeMatch[1].toUpperCase();
    constraintStr = rest.slice(typeMatch[0].length);
    constraintOffset = restOffset + typeMatch[0].length;
  }

  // Scan top-level inline constraints (outside parentheses and quotes)
  let hasInlinePk = false;
  let hasInlineUnique = false;
  let hasInlineReferences = false;
  let depth = 0;
  let topLevelTokens = '';
  for (let i = 0; i < constraintStr.length; i++) {
    const ch = constraintStr[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i++;
      while (i < constraintStr.length) {
        if (constraintStr[i] === ch) {
          if (constraintStr[i + 1] === ch) { i += 2; continue; }
          break;
        }
        i++;
      }
      topLevelTokens += ' ';
      continue;
    }
    if (ch === '(') { depth++; topLevelTokens += ' '; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); topLevelTokens += ' '; continue; }
    if (depth === 0) topLevelTokens += ch;
  }

  if (/\bPRIMARY\s+KEY\b/i.test(topLevelTokens)) hasInlinePk = true;
  if (/\bUNIQUE\b/i.test(topLevelTokens)) hasInlineUnique = true;
  if (/\bREFERENCES\b/i.test(topLevelTokens)) hasInlineReferences = true;
  const inlineReferences = hasInlineReferences ? parseReferencesTarget(constraintStr) : null;

  return {
    colName,
    colType,
    rest,
    restOffset,
    constraintStr,
    constraintOffset,
    hasInlinePk,
    hasInlineUnique,
    hasInlineReferences,
    inlineReferences,
  };
}

/** Checks whether a CREATE INDEX WHERE clause covers non-null rows of `fkCols`. */
function indexWhereCoversFk(whereClause, fkCols) {
  if (!whereClause || !whereClause.trim()) return true;
  const trimmed = whereClause.trim();
  if (fkCols.length === 1) {
    const col = fkCols[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^(?:"${col}"|\`${col}\`|\\[${col}\\]|${col})\\s+IS\\s+NOT\\s+NULL$`, 'i');
    return re.test(trimmed);
  }
  return false;
}

/**
 * Checks syntax-safety regex rules matching test/account-d1-schema.ts and test/entries-d1-schema.ts
 * (no PRAGMA, BEGIN, COMMIT, INSERT ... VALUES, or INSERT OR IGNORE).
 */
function checkMigrationSyntaxRules(name, stripped) {
  const problems = [];
  const noTriggers = stripped.replace(/\bCREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b[\s\S]*?\bEND\s*;/gi, '');

  const hasInsertOrIgnore = /\bINSERT\s+OR\s+IGNORE\b/i.test(noTriggers);
  const hasInsertValues = /\bINSERT\s+INTO\s+["'`]?\w+["'`]?(?:\s*\([^;]*\))?\s+VALUES\b/i.test(noTriggers);
  if (hasInsertOrIgnore) {
    problems.push(`${name}: INSERT OR IGNORE is forbidden in D1 migrations (use INSERT INTO ... SELECT ... ON CONFLICT(...) DO NOTHING)`);
  }
  if (hasInsertValues) {
    problems.push(`${name}: INSERT ... VALUES is forbidden in D1 migrations (use INSERT INTO ... SELECT ...)`);
  }

  const body = noTriggers.replace(/\bINSERT\s+INTO\s+["'`]?\w+["'`]?(?:\s*\([^;]*\))?\s+SELECT\b[\s\S]*?;/gi, '');
  for (const [label, banned] of [
    ['INSERT', /\bINSERT\b/i],
    ['PRAGMA', /\bPRAGMA\b/i],
    ['BEGIN', /\bBEGIN\b/i],
    ['COMMIT', /\bCOMMIT\b/i],
  ]) {
    if (label === 'INSERT' && (hasInsertOrIgnore || hasInsertValues)) continue;
    if (banned.test(body)) {
      problems.push(`${name}: ${label} is forbidden in D1 migrations (matches test/account-d1-schema.ts & test/entries-d1-schema.ts)`);
    }
  }
  return problems;
}

/**
 * Checks all D1 migration files `{ name, sql }` against Phase 4 Schema Governance rules.
 * Migrations < 0088 are grandfathered for DDL rules while still checked for migration syntax safety.
 */
export function schemaGovernanceProblems({ migrations }) {
  const problems = [];
  const sorted = [...migrations].sort((a, b) => a.name.localeCompare(b.name));

  for (const { name, sql } of sorted) {
    if (typeof sql !== 'string') continue;
    const { stripped, allowLines } = stripCommentsAndCollectAllows(sql);
    problems.push(...checkMigrationSyntaxRules(name, stripped));

    const numMatch = /^(\d{4})_/.exec(name);
    if (!numMatch) continue;
    const num = Number(numMatch[1]);
    if (num < GOVERNANCE_FROM_MIGRATION) continue;

    const stmts = splitStatements(stripped);

    // First pass: collect CREATE [UNIQUE] INDEX and ALTER TABLE ... RENAME TO statements in this migration.
    const tableIndexes = new Map();
    const renamedTo = new Map();
    for (const stmt of stmts) {
      const altMatch = /^ALTER\s+TABLE\s+/i.exec(stmt.text);
      if (altMatch) {
        const srcIdent = readIdent(stmt.text, altMatch[0].length);
        if (srcIdent) {
          const rest = stmt.text.slice(srcIdent.next);
          const renMatch = /^\s+RENAME\s+TO\s+/i.exec(rest);
          if (renMatch) {
            const dstIdent = readIdent(rest, renMatch[0].length);
            if (dstIdent) renamedTo.set(srcIdent.name.toLowerCase(), dstIdent.name.toLowerCase());
          }
        }
        continue;
      }
      const m = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|\w+)\s+ON\s+/i.exec(stmt.text);
      if (!m) continue;
      const tblIdent = readIdent(stmt.text, m[0].length);
      if (!tblIdent) continue;
      const afterTbl = stmt.text.slice(tblIdent.next);
      const openRel = afterTbl.indexOf('(');
      if (openRel < 0) continue;
      const openIdx = tblIdent.next + openRel;
      const closeIdx = findMatchingParen(stmt.text, openIdx);
      if (closeIdx < 0) continue;
      const cols = parseColumnList(stmt.text.slice(openIdx + 1, closeIdx));
      if (!cols || !cols.length) continue;
      const afterCols = stmt.text.slice(closeIdx + 1).trim();
      const whereMatch = /^WHERE\s+([\s\S]+)$/i.exec(afterCols);
      const key = tblIdent.name.toLowerCase();
      tableIndexes.set(key, [...(tableIndexes.get(key) ?? []), { cols, where: whereMatch ? whereMatch[1] : null }]);
    }

    // Second pass: validate CREATE TABLE, CREATE VIRTUAL TABLE, and ALTER TABLE statements.
    for (const stmt of stmts) {
      const stmtLine = lineAt(stripped, stmt.start);

      // CREATE VIRTUAL TABLE (only anti-micro-table applies for >= 0090)
      const virtMatch = /^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?VIRTUAL\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(stmt.text);
      if (virtMatch) {
        const tblIdent = readIdent(stmt.text, virtMatch[0].length);
        if (tblIdent && num >= ANTI_MICRO_TABLE_FROM_MIGRATION) {
          const tableName = tblIdent.name;
          if (!ALLOWED_MICRO_TABLES.has(tableName) && MICRO_TABLE_SUFFIX.test(tableName)) {
            problems.push(`${name}:${stmtLine}: micro-table "${tableName}" is forbidden (merge into kv_state, job_leases, rate_counters, or a domain table)`);
          }
        }
        continue;
      }

      // CREATE TABLE
      const createMatch = /^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(stmt.text);
      if (createMatch) {
        const tblIdent = readIdent(stmt.text, createMatch[0].length);
        if (!tblIdent) continue;
        const tableName = tblIdent.name;

        if (num >= ANTI_MICRO_TABLE_FROM_MIGRATION && !ALLOWED_MICRO_TABLES.has(tableName) && MICRO_TABLE_SUFFIX.test(tableName)) {
          problems.push(`${name}:${stmtLine}: micro-table "${tableName}" is forbidden (merge into kv_state, job_leases, rate_counters, or a domain table)`);
        }

        const afterTbl = stmt.text.slice(tblIdent.next);
        const openRel = afterTbl.indexOf('(');
        if (openRel < 0) {
          problems.push(`${name}:${stmtLine}: table "${tableName}" must have an explicit column list, PRIMARY KEY, and STRICT`);
          continue;
        }
        const openIdx = tblIdent.next + openRel;
        const closeIdx = findMatchingParen(stmt.text, openIdx);
        if (closeIdx < 0) continue;

        const body = stmt.text.slice(openIdx + 1, closeIdx);
        const tail = stmt.text.slice(closeIdx + 1);
        if (!/\bSTRICT\b/i.test(tail)) {
          problems.push(`${name}:${stmtLine}: table "${tableName}" must declare STRICT`);
        }

        const items = splitTopLevelCommas(body, stmt.start + openIdx + 1);
        const pkIndexes = [];
        const uniqueIndexes = [];
        const foreignKeys = [];
        const textUserIdCols = [];
        let hasPrimaryKey = false;

        for (const item of items) {
          const itemLine = lineAt(stripped, item.start);
          const constraintMatch = CONSTRAINT_START.exec(item.text);
          if (constraintMatch) {
            const kind = constraintMatch[1].toUpperCase().replace(/\s+/g, ' ');
            if (kind === 'PRIMARY KEY') {
              hasPrimaryKey = true;
              const pOpen = item.text.indexOf('(', constraintMatch[0].length);
              const pClose = pOpen >= 0 ? findMatchingParen(item.text, pOpen) : -1;
              if (pClose > pOpen) {
                const cols = parseColumnList(item.text.slice(pOpen + 1, pClose));
                if (cols?.length) pkIndexes.push(cols);
              }
            } else if (kind === 'UNIQUE') {
              const uOpen = item.text.indexOf('(', constraintMatch[0].length);
              const uClose = uOpen >= 0 ? findMatchingParen(item.text, uOpen) : -1;
              if (uClose > uOpen) {
                const cols = parseColumnList(item.text.slice(uOpen + 1, uClose));
                if (cols?.length) uniqueIndexes.push(cols);
              }
            } else if (kind === 'CHECK') {
              problems.push(...scanChecksInFragment({
                file: name,
                stripped,
                allowLines,
                fragment: item.text,
                baseOffset: item.start,
                itemStart: item.start,
              }));
            } else if (kind === 'FOREIGN KEY') {
              const fkOpen = item.text.indexOf('(', constraintMatch[0].length);
              const fkClose = fkOpen >= 0 ? findMatchingParen(item.text, fkOpen) : -1;
              if (fkClose > fkOpen) {
                const cols = parseColumnList(item.text.slice(fkOpen + 1, fkClose));
                const ref = parseReferencesTarget(item.text.slice(fkClose + 1));
                if (cols?.length) foreignKeys.push({ cols, line: itemLine, ref });
              }
            }
            continue;
          }

          // Column definition
          const col = parseColumnDef(item);
          if (!col) continue;
          const isRebuild = renamedTo.has(tableName.toLowerCase());
          problems.push(...checkColumnHygiene({
            file: name,
            tableName,
            colName: col.colName,
            colType: col.colType,
            line: itemLine,
            migrationNum: num,
            allowLines,
            isRebuild,
          }));
          if (num >= IDENTITY_COLUMNS_FROM_MIGRATION && col.colName === 'user_id' && col.colType === 'TEXT') {
            textUserIdCols.push({ line: itemLine, inlineReferences: col.inlineReferences });
          }
          problems.push(...scanChecksInFragment({
            file: name,
            stripped,
            allowLines,
            fragment: col.constraintStr,
            baseOffset: col.constraintOffset,
            itemStart: item.start,
          }));
          if (col.hasInlinePk) {
            hasPrimaryKey = true;
            pkIndexes.push([col.colName]);
          }
          if (col.hasInlineUnique) {
            uniqueIndexes.push([col.colName]);
          }
          if (col.hasInlineReferences) {
            foreignKeys.push({ cols: [col.colName], line: itemLine, ref: col.inlineReferences });
          }
        }

        for (const u of textUserIdCols) {
          const hasUsersRef = referencesUsersId(u.inlineReferences) || foreignKeys.some(
            fk => fk.cols.length === 1 && fk.cols[0] === 'user_id' && referencesUsersId(fk.ref),
          );
          if (!hasUsersRef) {
            problems.push(
              `${name}:${u.line}: ${tableName}.user_id: user_id TEXT must declare REFERENCES users(id) (use qq_id INTEGER for QQ numeric IDs)`,
            );
          }
        }

        if (!hasPrimaryKey) {
          problems.push(`${name}:${stmtLine}: table "${tableName}" must declare an explicit PRIMARY KEY`);
        }

        const renamedTarget = renamedTo.get(tableName.toLowerCase());
        const externalIndexes = [
          ...(tableIndexes.get(tableName.toLowerCase()) ?? []),
          ...(renamedTarget ? (tableIndexes.get(renamedTarget) ?? []) : []),
        ];
        for (const fk of foreignKeys) {
          const coveredByInlineOrTable = [...pkIndexes, ...uniqueIndexes].some(
            idxCols => fk.cols.length <= idxCols.length && fk.cols.every((c, i) => idxCols[i] === c),
          );
          const coveredByCreateIndex = externalIndexes.some(
            idx => fk.cols.length <= idx.cols.length
              && fk.cols.every((c, i) => idx.cols[i] === c)
              && indexWhereCoversFk(idx.where, fk.cols),
          );
          if (!coveredByInlineOrTable && !coveredByCreateIndex) {
            problems.push(
              `${name}:${fk.line}: ${tableName}(${fk.cols.join(', ')}): foreign-key REFERENCES column must be indexed (PK, leading PK column, UNIQUE, or CREATE INDEX)`,
            );
          }
        }
        continue;
      }

      // ALTER TABLE ... ADD [COLUMN] ... / RENAME TO ...
      const alterMatch = /^ALTER\s+TABLE\s+/i.exec(stmt.text);
      if (alterMatch) {
        const tblIdent = readIdent(stmt.text, alterMatch[0].length);
        if (!tblIdent) continue;
        const tableName = tblIdent.name;
        const rest = stmt.text.slice(tblIdent.next);
        const restOffset = stmt.start + tblIdent.next;

        const renameMatch = /^\s+RENAME\s+TO\s+/i.exec(rest);
        if (renameMatch && num >= ANTI_MICRO_TABLE_FROM_MIGRATION) {
          const nextIdent = readIdent(rest, renameMatch[0].length);
          if (nextIdent && !ALLOWED_MICRO_TABLES.has(nextIdent.name) && MICRO_TABLE_SUFFIX.test(nextIdent.name)) {
            problems.push(`${name}:${stmtLine}: micro-table "${nextIdent.name}" is forbidden (merge into kv_state, job_leases, rate_counters, or a domain table)`);
          }
          continue;
        }

        const addColMatch = /^\s+ADD\s+(?:COLUMN\s+)?/i.exec(rest);
        if (addColMatch) {
          const colStart = restOffset + addColMatch[0].length;
          const colText = rest.slice(addColMatch[0].length).trim();
          const col = parseColumnDef({ text: colText, start: colStart, end: stmt.end });
          if (!col) continue;
          problems.push(...checkColumnHygiene({
            file: name,
            tableName,
            colName: col.colName,
            colType: col.colType,
            line: stmtLine,
            migrationNum: num,
          }));
          if (num >= IDENTITY_COLUMNS_FROM_MIGRATION && col.colName === 'user_id' && col.colType === 'TEXT' && !referencesUsersId(col.inlineReferences)) {
            problems.push(
              `${name}:${stmtLine}: ${tableName}.user_id: user_id TEXT must declare REFERENCES users(id) (use qq_id INTEGER for QQ numeric IDs)`,
            );
          }
          problems.push(...scanChecksInFragment({
            file: name,
            stripped,
            allowLines,
            fragment: col.constraintStr,
            baseOffset: col.constraintOffset,
            itemStart: stmt.start,
          }));
          if (col.hasInlineReferences) {
            const externalIndexes = tableIndexes.get(tableName.toLowerCase()) ?? [];
            const covered = col.hasInlineUnique || externalIndexes.some(
              idx => idx.cols[0] === col.colName && indexWhereCoversFk(idx.where, [col.colName]),
            );
            if (!covered) {
              problems.push(
                `${name}:${stmtLine}: ${tableName}(${col.colName}): foreign-key REFERENCES column must be indexed (UNIQUE or CREATE INDEX)`,
              );
            }
          }
        }
      }
    }
  }

  return problems;
}
