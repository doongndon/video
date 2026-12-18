// The expression language (표현식): a compiler from After Effects-style JavaScript to a sandboxed
// function. It parses the code (statements and expressions of the JavaScript subset expressions
// use) and writes it again so that
//   - vector maths works with operators like in After Effects: [1, 2] + [3, 4], value * 2, -value
//     (+ - * / become __add / __sub / __mul / __div, unary minus __neg)
//   - the value of the last statement is the result (also inside a final if / else)
//   - names that are not declared in the expression, not part of the After Effects API and not
//     safe JavaScript built-ins (Math, Number…) are refused: no window, document, eval, Function…
//   - computed member access goes through __get / __set / __call, which refuse 'constructor',
//     '__proto__' and the like, so the Function constructor cannot be reached
//   - every loop counts its turns (a runaway loop stops with an error instead of hanging)
// compile(src, apiNames) → (h) => result   h: the API object (its names are read as h.name)
// Errors are thrown as ExprError with a Korean message and a line number.

export class ExprError extends Error {
  constructor(msg, line = 0) {
    super(line ? `${line}행: ${msg}` : msg);
    this.line = line;
  }
}

const KEYWORDS = new Set(['var', 'let', 'const', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'break', 'continue', 'new', 'typeof', 'void', 'delete', 'instanceof', 'in', 'of', 'true', 'false', 'null', 'this', 'switch', 'case', 'default', 'throw', 'try', 'catch', 'finally', 'class', 'import', 'export', 'with', 'yield', 'async', 'await', 'debugger', 'super']);

/** Built-ins expressions may use by name (plain data and pure functions only). */
export const SAFE_GLOBALS = new Set(['Math', 'Number', 'String', 'Array', 'JSON', 'Boolean', 'Date', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'Infinity', 'NaN', 'undefined', 'Error', 'RangeError', 'TypeError']);

/** Member names that lead to the Function constructor or prototypes. */
export const FORBIDDEN_KEYS = new Set(['constructor', '__proto__', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__', 'caller', 'callee', 'arguments']);

const PUNCT = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>',
  '{', '}', '(', ')', '[', ']', ';', ',', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', '!', '~', '?', ':', '=', '.'];

// ---------------------------------------------------------------- tokens

function tokenize(src) {
  const out = [];
  let i = 0;
  let line = 1;
  let nl = false;
  const err = (m) => { throw new ExprError(m, line); };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; nl = true; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0) err('주석이 닫히지 않았습니다 (*/)');
      for (let k = i; k < e; k++) if (src[k] === '\n') { line++; nl = true; }
      i = e + 2;
      continue;
    }
    if (c < ' ' && c !== '\t') err('쓸 수 없는 문자가 있습니다');
    const tok = { line, nl };
    nl = false;
    const num = /^(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(src.slice(i, i + 64));
    if (num && !(c === '.' && !/\d/.test(src[i + 1] || ''))) {
      out.push({ ...tok, t: 'num', v: num[0] });
      i += num[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\') j++;
        if (src[j] === '\n') err('문자열이 닫히지 않았습니다');
        j++;
      }
      if (j >= src.length) err('문자열이 닫히지 않았습니다');
      out.push({ ...tok, t: 'str', v: src.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    if (c === '`') {
      // template literal: raw chunks and the source of each ${ } part
      const chunks = [];
      const parts = [];
      let j = i + 1;
      let chunk = '';
      for (;;) {
        if (j >= src.length) err('템플릿 문자열이 닫히지 않았습니다');
        const d = src[j];
        if (d === '\\') { chunk += d + src[j + 1]; j += 2; continue; }
        if (d === '`') break;
        if (d === '$' && src[j + 1] === '{') {
          let depth = 1;
          let k = j + 2;
          while (k < src.length && depth) {
            if (src[k] === '{') depth++;
            else if (src[k] === '}') depth--;
            else if (src[k] === '"' || src[k] === "'" || src[k] === '`') {
              const q = src[k];
              k++;
              while (k < src.length && src[k] !== q) k += src[k] === '\\' ? 2 : 1;
            }
            if (depth) k++;
          }
          if (depth) err('템플릿 문자열의 ${ }가 닫히지 않았습니다');
          chunks.push(chunk);
          chunk = '';
          parts.push(src.slice(j + 2, k));
          j = k + 1;
          continue;
        }
        if (d === '\n') line++;
        chunk += d;
        j++;
      }
      chunks.push(chunk);
      out.push({ ...tok, t: 'tmpl', chunks, parts });
      i = j + 1;
      continue;
    }
    const name = /^[A-Za-z_$\u00c0-\uffff][\w$\u00c0-\uffff]*/.exec(src.slice(i, i + 256));
    if (name) {
      out.push({ ...tok, t: 'name', v: name[0] });
      i += name[0].length;
      continue;
    }
    const p = PUNCT.find((x) => src.startsWith(x, i));
    if (!p) err(`알 수 없는 문자: ${c}`);
    out.push({ ...tok, t: 'punc', v: p });
    i += p.length;
  }
  out.push({ t: 'eof', v: '', line, nl: true });
  return out;
}

// ---------------------------------------------------------------- parser / code writer

const BINARY = {
  '??': 1, '||': 2, '&&': 3, '|': 4, '^': 5, '&': 6, '==': 7, '!=': 7, '===': 7, '!==': 7,
  '<': 8, '>': 8, '<=': 8, '>=': 8, instanceof: 8, in: 8, '<<': 9, '>>': 9, '>>>': 9,
  '+': 10, '-': 10, '*': 11, '/': 11, '%': 11, '**': 12,
};
const VEC_OP = { '+': '__add', '-': '__sub', '*': '__mul', '/': '__div' };
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=']);
const MARK = '\u0001';

class Parser {
  constructor(src, shared = null) {
    this.toks = tokenize(src);
    this.i = 0;
    // names the expression declares (var / let / const / function / params / catch) and assigns
    this.declared = shared?.declared || new Set();
    this.assigned = shared?.assigned || new Set();
    this.refs = shared?.refs || [];
  }

  get tok() { return this.toks[this.i]; }
  peek(n = 1) { return this.toks[Math.min(this.toks.length - 1, this.i + n)]; }
  is(v, tok = this.tok) { return (tok.t === 'punc' || tok.t === 'name') && tok.v === v; }
  next() { return this.toks[this.i++]; }
  eat(v) {
    if (!this.is(v)) return false;
    this.i++;
    return true;
  }
  fail(msg, tok = this.tok) { throw new ExprError(msg, tok.line); }
  expect(v) {
    if (!this.eat(v)) this.fail(this.tok.t === 'eof' ? `'${v}'이(가) 필요한데 표현식이 끝났습니다` : `'${v}'이(가) 필요한 곳에 '${this.tok.v || this.tok.t}'이(가) 있습니다`);
  }
  name(declare = false) {
    const t = this.tok;
    if (t.t !== 'name' || KEYWORDS.has(t.v)) this.fail(`이름이 필요한 곳에 '${t.v}'이(가) 있습니다`);
    this.checkName(t.v);
    this.i++;
    if (declare) this.declared.add(t.v);
    return t.v;
  }
  checkName(n) {
    if (n.startsWith('__')) this.fail(`'${n}'처럼 __로 시작하는 이름은 쓸 수 없습니다`);
    if (n === 'eval' || n === 'arguments') this.fail(`'${n}'은(는) 표현식에서 쓸 수 없습니다`);
  }
  semi() {
    if (this.eat(';')) return;
    if (this.is('}') || this.tok.t === 'eof' || this.tok.nl) return;
    this.fail(`'${this.tok.v}' 앞에 ; 또는 줄바꿈이 필요합니다`);
  }

  // ---- statements: { type: 'expr' | 'if' | 'block' | 'other', code, … }

  program() {
    const body = [];
    while (this.tok.t !== 'eof') body.push(this.statement());
    return body;
  }

  block() {
    this.expect('{');
    const body = [];
    while (!this.is('}')) {
      if (this.tok.t === 'eof') this.fail('블록이 닫히지 않았습니다 (})');
      body.push(this.statement());
    }
    this.expect('}');
    return { type: 'block', body };
  }

  statement() {
    const t = this.tok;
    if (this.is('{')) return this.block();
    if (this.eat(';')) return { type: 'other', code: ';' };
    if (t.t === 'name') {
      switch (t.v) {
        case 'var': case 'let': case 'const': {
          this.i++;
          const code = `${t.v} ${this.declList()}`;
          this.semi();
          return { type: 'other', code: `${code};` };
        }
        case 'function': {
          this.i++;
          const n = this.name(true);
          return { type: 'other', code: `function ${n}${this.funcRest()}` };
        }
        case 'if': {
          this.i++;
          this.expect('(');
          const test = this.expr();
          this.expect(')');
          const cons = this.statement();
          const alt = this.eat('else') ? this.statement() : null;
          return { type: 'if', test, cons, alt };
        }
        case 'for': return this.forStatement();
        case 'while': {
          this.i++;
          this.expect('(');
          const test = this.expr();
          this.expect(')');
          return { type: 'other', code: `while (${test}) { __g(); ${emit(this.statement())} }` };
        }
        case 'do': {
          this.i++;
          const body = this.statement();
          this.expect('while');
          this.expect('(');
          const test = this.expr();
          this.expect(')');
          this.eat(';');
          return { type: 'other', code: `do { __g(); ${emit(body)} } while (${test});` };
        }
        case 'return': {
          this.i++;
          const v = this.is(';') || this.is('}') || this.tok.t === 'eof' || this.tok.nl ? '' : this.expr();
          this.semi();
          return { type: 'other', code: `return ${v};` };
        }
        case 'break': case 'continue':
          this.i++;
          this.semi();
          return { type: 'other', code: `${t.v};` };
        case 'throw': {
          this.i++;
          const v = this.expr();
          this.semi();
          return { type: 'other', code: `throw ${v};` };
        }
        case 'switch': return this.switchStatement();
        case 'try': {
          this.i++;
          let code = `try ${emit(this.block())}`;
          if (this.eat('catch')) {
            let param = '';
            if (this.eat('(')) {
              param = `(${this.name(true)})`;
              this.expect(')');
            }
            code += ` catch ${param} ${emit(this.block())}`;
          }
          if (this.eat('finally')) code += ` finally ${emit(this.block())}`;
          return { type: 'other', code };
        }
        case 'class': case 'import': case 'export': case 'with': case 'async': case 'await': case 'yield': case 'debugger': case 'super':
          this.fail(`'${t.v}'은(는) 표현식에서 쓸 수 없습니다`);
          break;
        default: break;
      }
    }
    const code = this.expr();
    this.semi();
    return { type: 'expr', code };
  }

  declList() {
    const parts = [];
    do {
      const n = this.name(true);
      parts.push(this.eat('=') ? `${n} = ${this.assign()}` : n);
    } while (this.eat(','));
    return parts.join(', ');
  }

  forStatement() {
    this.i++;
    this.expect('(');
    let head;
    const kw = this.tok.t === 'name' && ['var', 'let', 'const'].includes(this.tok.v) ? this.tok.v : null;
    if (kw && this.peek(2).t === 'name' && ['of', 'in'].includes(this.peek(2).v)) {
      this.i++;
      const n = this.name(true);
      const op = this.next().v;
      head = `${kw} ${n} ${op} ${this.expr()}`;
    } else if (this.tok.t === 'name' && !KEYWORDS.has(this.tok.v) && this.is('of', this.peek()) ) {
      const n = this.name();
      this.assigned.add(n);
      this.i++;
      head = `${MARK}${n}${MARK} of ${this.expr()}`;
    } else {
      let init = '';
      if (kw) {
        this.i++;
        init = `${kw} ${this.declList()}`;
      } else if (!this.is(';')) init = this.expr();
      this.expect(';');
      const test = this.is(';') ? '' : this.expr();
      this.expect(';');
      const update = this.is(')') ? '' : this.expr();
      head = `${init}; ${test}; ${update}`;
    }
    this.expect(')');
    return { type: 'other', code: `for (${head}) { __g(); ${emit(this.statement())} }` };
  }

  switchStatement() {
    this.i++;
    this.expect('(');
    const d = this.expr();
    this.expect(')');
    this.expect('{');
    let code = `switch (${d}) {`;
    while (!this.eat('}')) {
      if (this.eat('case')) {
        code += ` case ${this.expr()}:`;
        this.expect(':');
      } else if (this.eat('default')) {
        code += ' default:';
        this.expect(':');
      } else if (this.tok.t === 'eof') this.fail('switch 블록이 닫히지 않았습니다');
      else code += ` ${emit(this.statement())}`;
    }
    return { type: 'other', code: `${code} }` };
  }

  /** (params) { body } of a function: params are declared names. */
  funcRest() {
    this.expect('(');
    const ps = [];
    while (!this.is(')')) {
      const rest = this.eat('...');
      const n = this.name(true);
      ps.push(`${rest ? '...' : ''}${n}${!rest && this.eat('=') ? ` = ${this.assign()}` : ''}`);
      if (!this.eat(',')) break;
    }
    this.expect(')');
    return `(${ps.join(', ')}) ${emit(this.block())}`;
  }

  // ---- expressions → code strings; this.last tells whether the last one is an assignable target

  expr() {
    const parts = [this.assign()];
    while (this.eat(',')) parts.push(this.assign());
    this.last = null;
    return parts.length > 1 ? `(${parts.join(', ')})` : parts[0];
  }

  isArrow() {
    if (this.tok.t === 'name' && !KEYWORDS.has(this.tok.v) && this.is('=>', this.peek())) return true;
    if (!this.is('(')) return false;
    let depth = 0;
    for (let k = this.i; k < this.toks.length; k++) {
      const t = this.toks[k];
      if (t.t === 'punc' && (t.v === '(' || t.v === '[' || t.v === '{')) depth++;
      else if (t.t === 'punc' && (t.v === ')' || t.v === ']' || t.v === '}')) {
        depth--;
        if (!depth) return this.is('=>', this.toks[k + 1]);
      } else if (t.t === 'eof') return false;
    }
    return false;
  }

  arrow() {
    let params;
    if (this.tok.t === 'name') params = `(${this.name(true)})`;
    else {
      this.expect('(');
      const ps = [];
      while (!this.is(')')) {
        const rest = this.eat('...');
        const n = this.name(true);
        ps.push(`${rest ? '...' : ''}${n}${!rest && this.eat('=') ? ` = ${this.assign()}` : ''}`);
        if (!this.eat(',')) break;
      }
      this.expect(')');
      params = `(${ps.join(', ')})`;
    }
    this.expect('=>');
    if (this.is('{')) return `(${params} => ${emit(this.block())})`;
    return `(${params} => (${this.assign()}))`;
  }

  assign() {
    if (this.isArrow()) return this.arrow();
    const start = this.tok;
    const left = this.cond();
    const target = this.last;
    if (this.tok.t === 'punc' && ASSIGN.has(this.tok.v)) {
      const op = this.next().v;
      if (!target) this.fail('여기에는 값을 넣을 수 없습니다', start);
      const right = this.assign();
      this.last = null;
      const base = op.slice(0, -1);
      if (target.kind === 'name') {
        const n = target.name;
        if (SAFE_GLOBALS.has(n)) this.fail(`'${n}'에는 값을 넣을 수 없습니다`, start);
        if (op === '=') this.assigned.add(n);
        const ref = `${MARK}${n}${MARK}`;
        return VEC_OP[base] ? `(${ref} = ${VEC_OP[base]}(${ref}, ${right}))` : `(${ref} ${op} ${right})`;
      }
      const cur = `__get(${target.obj}, ${target.key})`;
      let val = right;
      if (op !== '=') val = VEC_OP[base] ? `${VEC_OP[base]}(${cur}, ${right})` : `(${cur} ${base} ${right})`;
      return `__set(${target.obj}, ${target.key}, ${val})`;
    }
    return left;
  }

  cond() {
    const test = this.binary(0);
    if (!this.is('?')) return test;
    this.i++;
    const a = this.assign();
    this.expect(':');
    const b = this.assign();
    this.last = null;
    return `(${test} ? ${a} : ${b})`;
  }

  binary(min) {
    let left = this.unary();
    for (;;) {
      const t = this.tok;
      const op = t.t === 'punc' || (t.t === 'name' && (t.v === 'instanceof' || t.v === 'in')) ? t.v : null;
      const prec = op != null ? BINARY[op] : undefined;
      if (prec === undefined || prec <= min) break;
      this.i++;
      const right = this.binary(op === '**' ? prec - 1 : prec);
      left = VEC_OP[op] ? `${VEC_OP[op]}(${left}, ${right})` : `(${left} ${op} ${right})`;
      this.last = null;
    }
    return left;
  }

  unary() {
    const t = this.tok;
    if (t.t === 'punc' && ['!', '~', '+', '-'].includes(t.v)) {
      this.i++;
      const v = this.unary();
      this.last = null;
      return t.v === '-' ? `__neg(${v})` : `(${t.v}${v})`;
    }
    if (t.t === 'name' && (t.v === 'typeof' || t.v === 'void')) {
      this.i++;
      const v = this.unary();
      this.last = null;
      return `(${t.v} ${v})`;
    }
    if (t.t === 'name' && t.v === 'delete') this.fail("'delete'는 표현식에서 쓸 수 없습니다");
    if (this.is('++') || this.is('--')) {
      this.i++;
      const v = this.unary();
      return this.step(this.last, t.v, true, t);
    }
    const e = this.postfix();
    return e;
  }

  /** ++ / -- on a name or a member. */
  step(target, op, prefix, at) {
    if (!target) this.fail(`'${op}'는 변수에만 쓸 수 있습니다`, at);
    this.last = null;
    if (target.kind === 'name') {
      this.assigned.add(target.name);
      const ref = `${MARK}${target.name}${MARK}`;
      return prefix ? `(${op}${ref})` : `(${ref}${op})`;
    }
    const d = op === '++' ? 1 : -1;
    return `__set(${target.obj}, ${target.key}, __get(${target.obj}, ${target.key}) + ${d})`;
  }

  postfix() {
    const e = this.callMember();
    if ((this.is('++') || this.is('--')) && !this.tok.nl) {
      const t = this.next();
      return this.step(this.last, t.v, false, t);
    }
    return e;
  }

  args() {
    const out = [];
    while (!this.is(')')) {
      out.push(this.eat('...') ? `...${this.assign()}` : this.assign());
      if (!this.eat(',')) break;
    }
    this.expect(')');
    return out.join(', ');
  }

  memberName() {
    const t = this.tok;
    if (t.t !== 'name') this.fail(`'.' 뒤에 이름이 필요합니다`);
    if (FORBIDDEN_KEYS.has(t.v)) this.fail(`'${t.v}'은(는) 표현식에서 쓸 수 없습니다`);
    this.i++;
    return t.v;
  }

  callMember() {
    let code;
    let target = null;
    if (this.eat('new')) {
      let callee = this.primary();
      while (this.eat('.')) callee = `${callee}.${this.memberName()}`;
      code = `new ${callee}(${this.eat('(') ? this.args() : ''})`;
    } else {
      code = this.primary();
      target = this.last;
    }
    for (;;) {
      if (this.eat('.')) {
        const n = this.memberName();
        target = { kind: 'member', obj: code, key: JSON.stringify(n) };
        code = `${code}.${n}`;
      } else if (this.eat('?.')) {
        if (this.eat('(')) code = `${code}?.(${this.args()})`;
        else if (this.eat('[')) {
          const k = this.expr();
          this.expect(']');
          code = `(${code} == null ? undefined : __get(${code}, ${k}))`;
        } else code = `${code}?.${this.memberName()}`;
        target = null;
      } else if (this.is('[') && !this.tok.nl) {
        this.i++;
        const k = this.expr();
        this.expect(']');
        target = { kind: 'member', obj: code, key: k, computed: true };
        code = `__get(${code}, ${k})`;
      } else if (this.is('(')) {
        this.i++;
        const a = this.args();
        code = target?.computed ? `__call(${target.obj}, ${target.key}, [${a}])` : `${code}(${a})`;
        target = null;
      } else break;
    }
    this.last = target;
    return code;
  }

  primary() {
    const t = this.next();
    this.last = null;
    if (t.t === 'num') return t.v;
    if (t.t === 'str') return t.v;
    if (t.t === 'tmpl') {
      let code = '`';
      t.chunks.forEach((c, k) => {
        code += c;
        if (k < t.parts.length) {
          const sub = new Parser(t.parts[k], this);
          const e = sub.expr();
          if (sub.tok.t !== 'eof') sub.fail('템플릿 문자열 안의 식이 올바르지 않습니다');
          code += `\${${e}}`;
        }
      });
      return `${code}\``;
    }
    if (t.t === 'punc') {
      if (t.v === '(') {
        const e = this.expr();
        this.expect(')');
        return `(${e})`;
      }
      if (t.v === '[') {
        const items = [];
        while (!this.is(']')) {
          if (this.is(',')) {
            this.i++;
            items.push('');
            continue;
          }
          items.push(this.eat('...') ? `...${this.assign()}` : this.assign());
          if (!this.eat(',')) break;
        }
        this.expect(']');
        this.last = null;
        return `[${items.join(', ')}]`;
      }
      if (t.v === '{') return this.object();
      this.fail(`'${t.v}'이(가) 올 수 없는 곳입니다`, t);
    }
    if (t.t === 'eof') this.fail('표현식이 중간에 끝났습니다', t);
    switch (t.v) {
      case 'true': case 'false': case 'null': return t.v;
      case 'function': {
        const n = this.tok.t === 'name' && !this.is('(') ? this.name(true) : '';
        return `(function ${n}${this.funcRest()})`;
      }
      case 'this': this.fail("'this' 대신 thisLayer 또는 thisProperty를 쓰세요", t); break;
      default: break;
    }
    if (KEYWORDS.has(t.v)) this.fail(`'${t.v}'이(가) 올 수 없는 곳입니다`, t);
    this.checkName(t.v);
    this.refs.push(t);
    this.last = { kind: 'name', name: t.v };
    return `${MARK}${t.v}${MARK}`;
  }

  object() {
    const parts = [];
    while (!this.is('}')) {
      if (this.eat('...')) parts.push(`...${this.assign()}`);
      else {
        const t = this.next();
        let key;
        if (t.t === 'name' || t.t === 'num') key = t.v;
        else if (t.t === 'str') key = t.v;
        else if (t.t === 'punc' && t.v === '[') {
          key = `[__key(${this.assign()})]`;
          this.expect(']');
        } else this.fail('객체의 이름이 올바르지 않습니다', t);
        const plain = t.t === 'str' ? t.v.slice(1, -1) : t.v;
        if (FORBIDDEN_KEYS.has(plain)) this.fail(`'${plain}'은(는) 표현식에서 쓸 수 없습니다`, t);
        if (this.eat(':')) parts.push(`${key}: ${this.assign()}`);
        else if (t.t === 'name' && (this.is(',') || this.is('}'))) {
          this.checkName(t.v);
          this.refs.push(t);
          parts.push(`${key}: ${MARK}${t.v}${MARK}`);
        } else this.fail("객체 안에 ':'이(가) 필요합니다", t);
      }
      if (!this.eat(',')) break;
    }
    this.expect('}');
    this.last = null;
    return `({${parts.join(', ')}})`;
  }
}

/** Code of a statement; `ret`: the statement's value is the function's result. */
function emit(s, ret = false) {
  if (!s) return ';';
  if (s.type === 'expr') return ret ? `return (${s.code});` : `${s.code};`;
  if (s.type === 'block') return `{ ${s.body.map((x, k) => emit(x, ret && k === s.body.length - 1)).join(' ')} }`;
  if (s.type === 'if') return `if (${s.test}) ${emit(s.cons, ret)} else ${s.alt ? emit(s.alt, ret) : ';'}`;
  return s.code;
}

const cache = new Map();

/**
 * Compile an expression. apiNames: the names the API object provides (read as h.name).
 * Returns fn(h) → result. Compiled functions are cached by source.
 */
export function compile(src, apiNames) {
  const key = src;
  const hit = cache.get(key);
  if (hit) {
    if (hit.error) throw hit.error;
    return hit.fn;
  }
  try {
    const p = new Parser(String(src));
    const body = p.program();
    if (!body.length) throw new ExprError('표현식이 비어 있습니다');
    // the last statement that is not a function declaration gives the result
    let last = body.length - 1;
    while (last > 0 && /^function /.test(body[last].code || '')) last--;
    let code = body.map((s, k) => emit(s, k === last)).join('\n');
    for (const t of p.refs) {
      const n = t.v;
      if (!p.declared.has(n) && !apiNames.has(n) && !SAFE_GLOBALS.has(n) && !p.assigned.has(n)) throw new ExprError(`'${n}'이(가) 정의되지 않았습니다`, t.line);
    }
    // implicit variables (x = 5 without var), like After Effects' sloppy JavaScript
    const implicit = [...p.assigned].filter((n) => !p.declared.has(n) && !apiNames.has(n) && !SAFE_GLOBALS.has(n));
    code = code.replace(/\u0001([^\u0001]+)\u0001/g, (_, n) => (!p.declared.has(n) && apiNames.has(n) ? `__h.${n}` : n));
    const head = implicit.length ? `var ${implicit.join(', ')};\n` : '';
    // eslint-disable-next-line no-new-func
    const inner = new Function('__h', '__add', '__sub', '__mul', '__div', '__neg', '__get', '__set', '__call', '__key', '__g', `"use strict";\n${head}${code}`);
    const fn = (h) => inner(h, h.__add, h.__sub, h.__mul, h.__div, h.__neg, h.__get, h.__set, h.__call, h.__key, h.__g);
    if (cache.size > 500) cache.clear();
    cache.set(key, { fn });
    return fn;
  } catch (err) {
    const e = err instanceof ExprError ? err : new ExprError(err instanceof SyntaxError ? `구문 오류: ${err.message}` : String(err.message || err));
    cache.set(key, { error: e });
    throw e;
  }
}
