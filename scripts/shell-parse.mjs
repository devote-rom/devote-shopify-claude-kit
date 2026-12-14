// A small reader for the shell lines Claude Code runs: bash, or PowerShell after the ship gate's
// fromPowerShell. It reads words the way the shell passes them (quotes, escapes, ~), keeps what runs
// inside $(...), backticks and <(...) as nested lists, skips comments and heredoc bodies the way the
// shell does, and splits lists at && || ; & newlines and pipes. A word whose value is only known at
// run time ($VAR, a glob, $(...)) has text null. Anything it does not follow (if, loops, functions,
// case, arithmetic) is reported in complex, never guessed. Used by scripts/push-target.mjs.
import { homedir } from "node:os";

class ParseError extends Error {}

// Deeper nesting than any real command, and well short of the stack: past it the command is not followed.
const MAX_DEPTH = 100;

// Words that start a compound command or change how the next one runs. A command holding one is not
// followed: an if, a loop or a function decides at run time which of its steps run.
const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac",
  "function", "select", "time", "coproc", "!", "[[", "]]", "}"]);

/** A small reader for the shell a Claude Code command runs in (bash, or PowerShell after fromPowerShell). */
class ShellParser {
  constructor(src, { powershell = false, depth = 0 } = {}) {
    this.powershell = powershell;
    this.depth = depth;
    this.s = src;
    this.i = 0;
    this.ahead = null;
    this.heredocs = [];
    this.complex = null;
  }

  fail(msg) { throw new ParseError(msg); }
  markComplex(reason) { this.complex ??= reason; }

  parseAll() {
    const lists = this.parseLists(null);
    return lists;
  }

  skipBlank() {
    const s = this.s;
    for (;;) {
      const c = s[this.i];
      if (c === " " || c === "\t" || c === "\r") { this.i++; continue; }
      if (c === "\\" && s[this.i + 1] === "\n") { this.i += 2; continue; }
      if (c === "\\" && s[this.i + 1] === "\r" && s[this.i + 2] === "\n") { this.i += 3; continue; }
      if (c === "#") { while (this.i < s.length && s[this.i] !== "\n") this.i++; continue; }
      return;
    }
  }

  peek() {
    if (!this.ahead) {
      this.skipBlank();
      this.ahead = this.lex();
    }
    return this.ahead;
  }

  next() {
    const t = this.peek();
    this.ahead = null;
    return t;
  }

  isOp(t, ...ops) { return t.type === "op" && ops.includes(t.op); }

  lex() {
    const s = this.s;
    const i = this.i;
    if (i >= s.length) return { type: "eof" };
    if (s[i] === "\n") {
      this.i++;
      this.readHeredocBodies();
      return { type: "op", op: "\n" };
    }
    const two = s.slice(i, i + 2);
    if (two === "<(" || two === ">(") return this.word();
    const redir = s.slice(i).match(/^\d*(?:<<<|<<-|<<|<>|<&|>&|>>|>\||&>>|&>|<|>)/);
    if (redir) {
      this.i += redir[0].length;
      return this.redirect(redir[0].replace(/^\d+/, ""));
    }
    for (const op of [";;&", ";;", ";&", "&&", "||", "|&", "|", "&", ";", "(", ")"]) {
      if (!s.startsWith(op, i)) continue;
      this.i += op.length;
      if (op.startsWith(";;") || op === ";&") this.markComplex("a case statement");
      return { type: "op", op };
    }
    return this.word();
  }

  word() {
    const w = this.readWord();
    if (!w) this.fail(`an unexpected ${JSON.stringify(this.s[this.i])}`);
    return w;
  }

  redirect(op) {
    if (op === "<<" || op === "<<-") {
      this.skipBlank();
      const w = this.readWord();
      if (!w) this.fail("a heredoc with no delimiter");
      // A delimiter holding $'...', $"...", $x or a backtick is spelled differently by bash than
      // by a plain reading, so where its body ends is not followed.
      if (/[$`]/.test(w.raw) || w.nested.length) this.markComplex("a heredoc delimiter with $ or a backtick in it");
      this.heredocs.push({ delim: w.lit, strip: op === "<<-" });
      return { type: "redir", op, target: null };
    }
    if (op === "<&" || op === ">&") {
      const fd = this.s.slice(this.i).match(/^(?:\d+|-)(?=$|[\s;&|()<>])/);
      if (fd) {
        this.i += fd[0].length;
        return { type: "redir", op, target: null };
      }
    }
    this.skipBlank();
    const target = this.readWord();
    if (!target) this.fail("a redirect with no target");
    return { type: "redir", op, target };
  }

  readHeredocBodies() {
    const pending = this.heredocs;
    this.heredocs = [];
    for (const { delim, strip } of pending) {
      for (;;) {
        if (this.i >= this.s.length) return; // no delimiter: bash reads the rest as the body
        let end = this.s.indexOf("\n", this.i);
        if (end < 0) end = this.s.length;
        const line = this.s.slice(this.i, end).replace(/\r$/, "");
        this.i = Math.min(end + 1, this.s.length);
        if ((strip ? line.replace(/^\t+/, "") : line) === delim) break;
      }
    }
  }

  /** One word: { text } is its value, or null when only known at run time; { lit } has quotes removed. */
  readWord() {
    const s = this.s;
    const start = this.i;
    let i = this.i;
    let text = "";
    let lit = "";
    let dynamic = false;
    let brace = false;
    let started = false;
    const nested = [];
    const add = (t) => { text += t; lit += t; };
    while (i < s.length) {
      const c = s[i];
      if (c === " " || c === "\t" || c === "\n" || c === "\r") break;
      if ((c === "<" || c === ">") && s[i + 1] === "(") {
        this.i = i + 2;
        nested.push(this.parseLists(")"));
        i = this.i;
        dynamic = started = true;
        continue;
      }
      if ("|&;()<>".includes(c)) break;
      started = true;
      if (c === "\\") {
        if (s[i + 1] === "\n") { i += 2; continue; }
        add(s[i + 1] ?? "");
        i += 2;
        continue;
      }
      if (c === "'") {
        const j = s.indexOf("'", i + 1);
        if (j < 0) this.fail("an unterminated quote");
        add(s.slice(i + 1, j));
        i = j + 1;
        continue;
      }
      if (c === '"') {
        i = this.doubleQuoted(i + 1, add, () => { dynamic = true; }, nested);
        continue;
      }
      if (c === "$") {
        const end = this.dollar(i, nested, false);
        if (end !== null) { dynamic = true; i = end; continue; }
        add("$");
        i++;
        continue;
      }
      if (c === "`") {
        i = this.backtick(i, nested);
        dynamic = true;
        continue;
      }
      if (c === "~" && i === start) {
        if (/^(?:$|[/\s;&|()<>])/.test(s.slice(i + 1))) { add(homedir()); i++; continue; }
        dynamic = true;
      }
      if ("*?[".includes(c)) dynamic = true;
      if (c === "{" || c === "}") brace = true;
      add(c);
      i++;
    }
    if (!started) return null;
    this.i = i;
    const raw = s.slice(start, i);
    if (brace && raw !== "{" && raw !== "}") dynamic = true;
    return { type: "word", text: dynamic ? null : text, lit, raw, nested };
  }

  doubleQuoted(i, add, markDynamic, nested) {
    const s = this.s;
    while (i < s.length && s[i] !== '"') {
      const c = s[i];
      if (c === "\\") {
        const n = s[i + 1];
        if (n === "\n") { i += 2; continue; }
        if (n !== undefined && '$`"\\'.includes(n)) { add(n); i += 2; continue; }
        add("\\");
        i++;
        continue;
      }
      if (c === "$") {
        const end = this.dollar(i, nested, true);
        if (end !== null) { markDynamic(); i = end; continue; }
      }
      if (c === "`") {
        i = this.backtick(i, nested);
        markDynamic();
        continue;
      }
      add(c);
      i++;
    }
    if (i >= s.length) this.fail("an unterminated quote");
    return i + 1;
  }

  /** The end of a $-expansion starting at i, or null when the $ is a plain character. */
  dollar(i, nested, inDoubleQuotes) {
    const s = this.s;
    const n = s[i + 1];
    if (n === "(") {
      if (s[i + 2] === "(") {
        this.markComplex("arithmetic $((...))");
        return this.skipBalanced(i + 1, "(", ")");
      }
      this.i = i + 2;
      nested.push(this.parseLists(")"));
      return this.i;
    }
    if (n === "{") return this.skipBalanced(i + 1, "{", "}");
    if (!inDoubleQuotes && n === "'") {
      let j = i + 2;
      while (j < s.length && s[j] !== "'") j += s[j] === "\\" ? 2 : 1;
      if (j >= s.length) this.fail("an unterminated quote");
      return j + 1;
    }
    if (!inDoubleQuotes && n === '"') return this.doubleQuoted(i + 2, () => {}, () => {}, nested);
    if (n !== undefined && /[A-Za-z_]/.test(n)) {
      let j = i + 1;
      while (j < s.length && /\w/.test(s[j])) j++;
      return j;
    }
    if (n !== undefined && /[0-9@*#?$!-]/.test(n)) return i + 2;
    return null;
  }

  skipBalanced(i, open, close) {
    const s = this.s;
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (c === "\\") { j++; continue; }
      if (c === "'" || c === '"') {
        let k = j + 1;
        while (k < s.length && s[k] !== c) k += s[k] === "\\" && c === '"' ? 2 : 1;
        j = k;
        continue;
      }
      if ((c === "$" && s[j + 1] === "(") || c === "`") this.markComplex("a command inside ${...} or $((...))");
      if (c === open) depth++;
      if (c === close && --depth === 0) return j + 1;
    }
    this.fail("an unclosed expansion");
  }

  backtick(i, nested) {
    const s = this.s;
    let j = i + 1;
    let body = "";
    while (j < s.length && s[j] !== "`") {
      if (s[j] === "\\" && "$`\\".includes(s[j + 1] ?? "")) { body += s[j + 1]; j += 2; continue; }
      body += s[j++];
    }
    if (j >= s.length) this.fail("an unterminated backtick");
    if (this.depth > MAX_DEPTH) this.fail("nesting too deep to follow");
    const inner = new ShellParser(body, { powershell: this.powershell, depth: this.depth + 1 });
    nested.push(inner.parseAll());
    if (inner.complex) this.markComplex(inner.complex);
    return j + 1;
  }

  /** Lists up to close: [{ pipes: [{ op, cmds }], sep }], where op is the && or || before a pipeline. */
  parseLists(close) {
    if (++this.depth > MAX_DEPTH) this.fail("nesting too deep to follow");
    try {
      return this.parseListsBody(close);
    } finally {
      this.depth--;
    }
  }

  parseListsBody(close) {
    const lists = [];
    let pipes = [];
    let op = null;
    const endList = (sep) => {
      if (pipes.length) lists.push({ pipes, sep });
      pipes = [];
    };
    for (;;) {
      const t = this.peek();
      if (t.type === "eof") {
        if (close) this.fail(`an unclosed ${close === ")" ? "(" : "{"}`);
        break;
      }
      if (this.isOp(t, ")")) {
        if (close !== ")") this.fail("an unmatched )");
        this.next();
        break;
      }
      if (close === "}" && !op && t.type === "word" && t.raw === "}") {
        this.next();
        break;
      }
      if (this.isOp(t, "\n", ";", "&")) {
        this.next();
        if (op) {
          if (t.op === "\n") continue;
          this.fail(`a dangling ${op}`);
        }
        endList(t.op);
        continue;
      }
      if (this.isOp(t, "&&", "||")) {
        this.next();
        if (!pipes.length || op) this.fail(`a dangling ${t.op}`);
        op = t.op;
        continue;
      }
      if (pipes.length && !op) this.markComplex("a command where the shell expects ; or &&");
      pipes.push({ op, cmds: this.parsePipeline() });
      op = null;
    }
    if (op) this.fail(`a dangling ${op}`);
    endList("");
    return lists;
  }

  parsePipeline() {
    const cmds = [this.parseCommand()];
    while (this.isOp(this.peek(), "|", "|&")) {
      this.next();
      while (this.isOp(this.peek(), "\n")) this.next();
      cmds.push(this.parseCommand());
    }
    return cmds;
  }

  trailingRedirects() {
    const redirs = [];
    while (this.peek().type === "redir") redirs.push(this.next());
    return redirs;
  }

  parseCommand() {
    const t = this.peek();
    if (this.isOp(t, "(")) {
      this.next();
      return { kind: "subshell", body: this.parseLists(")"), redirs: this.trailingRedirects() };
    }
    if (t.type === "word" && t.raw === "{") {
      this.next();
      return { kind: "group", body: this.parseLists("}"), redirs: this.trailingRedirects() };
    }
    const words = [];
    const redirs = [];
    for (;;) {
      const u = this.peek();
      if (u.type === "word") words.push(this.next());
      else if (u.type === "redir") redirs.push(this.next());
      else break;
    }
    if (!words.length && !redirs.length) this.fail("a missing command");
    if (words.length && this.isOp(this.peek(), "(")) this.markComplex("a function definition");
    if (words.length && KEYWORDS.has(words[0].raw)) this.markComplex(`the shell keyword ${words[0].raw}`);
    // In PowerShell { } is a script block that runs when something calls it (try, ForEach-Object, &).
    if (this.powershell && words.some((w) => /[{}]/.test(w.raw))) this.markComplex("a PowerShell script block");
    return { kind: "simple", words, redirs };
  }
}

/** The command parsed into lists, or { error } when it cannot be read. */
export function parseShell(command, { powershell = false } = {}) {
  const p = new ShellParser(String(command), { powershell });
  try {
    const lists = p.parseAll();
    return { lists, complex: p.complex };
  } catch (e) {
    if (e instanceof ParseError) return { error: e.message };
    if (e instanceof RangeError) return { error: "a command too deeply nested to read" };
    throw e;
  }
}
