// Recursive descent for §4.1 expression bodies, pipes, marked audiences and pure predicates.
import type { Expression, Fuel, MacroDiagnostic, Pipe, Predicate, Span } from "./ast";
import { diagnostic } from "./ast";

const mutations = ["setvar", "incvar", "decvar", "setglobalvar", "addvar"];
const filters = ["format", "upper", "lower", "title", "trim"] as const;
const operators = ["||", "&&", "==", "!=", ">=", "<=", ">", "<"];
const digit = (c: string) => c >= "0" && c <= "9";
const letter = (c: string) => c >= "a" && c <= "z" || c >= "A" && c <= "Z" || c === "_";
const ws = (c: string) => !!c && c.trim() === "";

export class ExpressionFault extends Error {
  constructor(readonly detail: MacroDiagnostic) {
    super(detail.code);
  }
}

export class ExpressionReader {
  private i = 0;
  constructor(private text: string, private span: Span, private fuel: Fuel) {}

  private get char(): string { return this.text[this.i] ?? ""; }
  private get done() { return this.i >= this.text.length; }
  private get quoted(): boolean { return this.char === '"' || this.char === "'"; }
  private skip() { while (ws(this.char)) this.i++; }

  private accept(token: string) {
    if (!this.text.startsWith(token, this.i)) return false;
    this.i += token.length;
    return true;
  }

  private fail(code: "ERR_MACRO_UNKNOWN" | "ERR_MACRO_SYNTAX" = "ERR_MACRO_SYNTAX"): never {
    throw new ExpressionFault(diagnostic(code, this.span));
  }

  private require(token: string) {
    this.skip();
    if (!this.accept(token)) this.fail();
  }

  private string() {
    if (!this.quoted) this.fail();
    const quote = this.text[this.i++];
    let value = "";
    while (!this.done) {
      if (this.accept(quote)) return value;
      if (this.accept("\\") && this.done) this.fail();
      value += this.text[this.i++];
    }
    return this.fail();
  }

  private identifier(part = false) {
    const start = this.i;
    if (!part && !letter(this.char)) this.fail();
    while (letter(this.char) || digit(this.char) || this.char === "-") this.i++;
    if (this.i === start) this.fail();
    const id = this.text.slice(start, this.i);
    if (!part && mutations.includes(id.toLowerCase())) {
      this.skip();
      this.accept("::") || this.accept("(");
      this.skip();
      const key = this.quoted ? this.string() : this.until(":,|) ");
      const suggestedFieldName = key.split(".").at(-1) || "value";
      throw new ExpressionFault({
        ...diagnostic("ERR_MACRO_MUTATION_FORBIDDEN", this.span),
        promotion: {
          suggestedFieldName,
          suggestedScope: key.startsWith("bp.") || id.toLowerCase() === "setglobalvar" ? "blueprint" : "scene",
          originalExpr: this.text,
        },
      });
    }
    return id;
  }

  private path(root: string) {
    let path = root;
    while (this.accept(".")) path += "." + this.identifier(true);
    return path;
  }

  private until(stops: string) {
    const start = this.i;
    while (!this.done && !stops.includes(this.char)) this.i++;
    return this.text.slice(start, this.i).trim();
  }

  secretAttrs() {
    const known: string[] = [], hiddenFrom: string[] = [];
    this.skip();
    while (!this.done) {
      const key = this.identifier();
      const values = key === "known" ? known : key === "hidden_from" ? hiddenFrom : this.fail();
      if (values.length || !this.accept("=")) this.fail();
      for (const item of this.string().split(",")) {
        this.fuel.take();
        if (!item.trim()) this.fail();
        values.push(item.trim());
      }
      if (!this.done && !ws(this.char)) this.fail();
      this.skip();
    }
    if (!known.length && !hiddenFrom.length) this.fail();
    return { known, hiddenFrom };
  }

  private args(names: string[], optional = false) {
    this.require("(");
    this.skip();
    const out: string[] = [];
    if (optional && this.accept(")")) return out;
    do {
      this.skip();
      let index = out.length;
      let value = this.quoted ? this.string() : this.until("=,)");
      if (this.accept("=")) {
        index = names.indexOf(value);
        this.skip();
        value = this.quoted ? this.string() : this.until(",)");
      }
      if (index < 0 || index >= names.length || out[index] !== undefined || !value) this.fail();
      out[index] = value;
      this.skip();
    } while (this.accept(","));
    this.require(")");
    if (names.some((_, i) => !out[i])) this.fail();
    return out;
  }

  private integer() {
    const start = this.i;
    while (digit(this.char)) this.i++;
    const n = Number(this.text.slice(start, this.i));
    if (this.i === start || !Number.isSafeInteger(n)) this.fail();
    return n;
  }

  private colon(name: string): Expression {
    this.skip();
    if (name === "outlet" || name === "wiki") {
      const key = this.quoted ? this.string() : this.until("|");
      if (!key) this.fail();
      return { kind: name, key };
    }
    if (name === "roll") {
      const count = this.char === "d" ? 1 : this.integer();
      this.require("d");
      const sides = this.integer();
      const keepHighest = this.accept("kh") ? this.integer() : count;
      this.skip();
      const offset = this.accept("+") ? this.integer() : this.accept("-") ? -this.integer() : 0;
      if (!keepHighest || keepHighest > count || !sides || sides > 2 ** 32 ||
        !Number.isSafeInteger(count * sides + Math.abs(offset))) this.fail();
      return { kind: "roll", count, sides, offset, ...(keepHighest < count && { keepHighest }) };
    }
    if (name !== "pick" && name !== "random") this.fail("ERR_MACRO_UNKNOWN");
    return this.choices(name, false);
  }

  private choices(name: "pick" | "random", call: boolean): Expression {
    const choices: string[] = [];
    // Tight bars separate choices. A spaced bar before a filter starts the pipe chain.
    while (!this.done) {
      this.skip();
      const value = this.quoted ? this.string() : this.until(call ? ",)" : "|");
      if (!value) this.fail();
      this.fuel.take();
      choices.push(value);
      this.skip();
      if (call) {
        if (this.accept(")")) return { kind: name, choices };
        this.require(",");
        continue;
      }
      if (this.char !== "|") break;
      if (ws(this.text[this.i - 1]) && ws(this.text[this.i + 1])) {
        let j = this.i + 1;
        while (ws(this.text[j])) j++;
        if (filters.some(f => this.text.startsWith(f, j) &&
          (!this.text[j + f.length] || ws(this.text[j + f.length]) || this.text[j + f.length] === "|"))) break;
      }
      this.i++;
      if (this.done) this.fail();
    }
    if (call || !choices.length) this.fail();
    return { kind: name, choices };
  }

  private expression(): Expression {
    const name = this.identifier();
    this.skip();
    if (this.accept("::")) return this.colon(name);
    if (this.char !== "(") return { kind: "path", path: this.path(name) };
    if (name === "roll") {
      const dice = new ExpressionReader(this.args(["notation"])[0], this.span, this.fuel);
      const expr = dice.colon(name);
      dice.skip();
      if (!dice.done) this.fail();
      return expr;
    }
    if (name === "pick" || name === "random") {
      this.require("(");
      return this.choices(name, true);
    }
    if (name === "clock") return { kind: "call", name, args: this.args(["format"], true) };
    if (name === "name" || name === "known_name") return { kind: "call", name, args: this.args(["entity"]) };
    if (name === "pronoun") {
      const args = this.args(["entity", "form"]);
      if (!["subj", "obj", "poss", "refl"].includes(args[1])) this.fail();
      return { kind: "call", name, args };
    }
    return this.fail("ERR_MACRO_UNKNOWN");
  }

  macro() {
    const expr = this.expression();
    const pipes: Pipe[] = [];
    this.skip();
    while (this.accept("|")) {
      this.fuel.take();
      this.skip();
      if (this.quoted) pipes.push({ fallback: this.string() });
      else {
        const name = this.identifier();
        const filter = filters.find(f => name === f);
        if (!filter) this.fail("ERR_MACRO_UNKNOWN");
        pipes.push(filter);
      }
      this.skip();
    }
    if (!this.done) this.fail();
    return { expr, pipes };
  }

  private primary(depth: number): Predicate {
    this.fuel.depth(depth);
    this.fuel.take();
    this.skip();
    if (this.accept("!")) return { kind: "not", operand: this.primary(depth + 1) };
    if (this.accept("(")) {
      const value = this.binary(0, depth + 1);
      this.require(")");
      return value;
    }
    if (this.quoted) return { kind: "literal", value: this.string() };
    if (this.char === "-" || digit(this.char)) {
      const start = this.i;
      this.accept("-");
      this.integer();
      if (this.accept(".")) this.integer();
      return { kind: "literal", value: Number(this.text.slice(start, this.i)) };
    }
    const id = this.identifier();
    if (id === "true" || id === "false") return { kind: "literal", value: id === "true" };
    if (id === "exists") return { kind: "exists", operand: this.primary(depth + 1) };
    if (id === "knows") return { kind: id, args: this.args(["seat", "fact"]) };
    if (id === "in_scene") return { kind: id, args: this.args(["entity"]) };
    return { kind: "path", path: this.path(id) };
  }

  private binary(min: number, depth: number): Predicate {
    let left = this.primary(depth);
    while (!this.done) {
      this.skip();
      const op = operators.find(o => this.text.startsWith(o, this.i));
      if (!op) break;
      const precedence = op === "||" ? 1 : op === "&&" ? 2 : 3;
      if (precedence < min) break;
      this.i += op.length;
      this.fuel.take();
      left = { kind: "binary", op, left, right: this.binary(precedence + 1, depth) };
    }
    return left;
  }

  predicate() {
    const result = this.binary(0, 0);
    this.skip();
    if (!this.done) this.fail();
    return result;
  }
}
