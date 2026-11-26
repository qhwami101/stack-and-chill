/**
 * Small regex tokenizer for code cards. It is APPROXIMATE (no real parsing): good enough for display, and it only ever
 * produces text tokens that React renders as text, so submitted code can never become markup.
 */
export type TokKind = "kw" | "str" | "num" | "com" | "fn" | "ty" | "plain";
export interface Tok { k: TokKind; v: string }

export const LANGUAGES = [
  "javascript", "typescript", "python", "cpp", "java", "csharp", "php", "html", "css", "sql", "bash", "go", "rust", "json",
] as const;
export type Lang = (typeof LANGUAGES)[number];

export const LANG_LABEL: Record<Lang, string> = {
  javascript: "JavaScript", typescript: "TypeScript", python: "Python", cpp: "C++", java: "Java", csharp: "C#", php: "PHP",
  html: "HTML", css: "CSS", sql: "SQL", bash: "Bash", go: "Go", rust: "Rust", json: "JSON",
};

const C_LIKE = ["if", "else", "for", "while", "return", "break", "continue", "switch", "case", "default", "new", "class", "try", "catch", "finally", "throw", "const", "let", "var", "static", "public", "private", "protected", "void", "this", "null", "true", "false", "import", "export", "from", "async", "await", "function", "interface", "type", "enum", "extends", "implements", "namespace", "using", "struct", "template", "typename", "int", "string", "bool", "float", "double", "char", "long", "final"];

const KEYWORDS: Record<Lang, string[]> = {
  javascript: C_LIKE, typescript: C_LIKE, java: C_LIKE, csharp: C_LIKE, cpp: C_LIKE, php: [...C_LIKE, "echo", "function", "foreach", "as"],
  python: ["def", "class", "return", "if", "elif", "else", "for", "while", "in", "not", "and", "or", "import", "from", "as", "with", "try", "except", "finally", "raise", "lambda", "None", "True", "False", "pass", "yield", "async", "await", "is"],
  go: ["package", "import", "func", "return", "if", "else", "for", "range", "go", "defer", "chan", "select", "switch", "case", "default", "type", "struct", "interface", "map", "var", "const", "nil", "true", "false", "make", "break", "continue"],
  rust: ["fn", "let", "mut", "pub", "use", "mod", "struct", "enum", "impl", "trait", "match", "if", "else", "for", "while", "loop", "return", "self", "Self", "async", "await", "move", "ref", "true", "false", "const", "static", "where", "as", "in"],
  sql: ["select", "from", "where", "insert", "into", "values", "update", "set", "delete", "create", "table", "index", "unique", "primary", "key", "foreign", "references", "join", "left", "right", "inner", "on", "group", "by", "order", "limit", "offset", "and", "or", "not", "null", "as", "check", "default", "distinct", "having"],
  bash: ["if", "then", "else", "fi", "for", "do", "done", "while", "case", "esac", "function", "in", "echo", "export", "local", "return", "set", "cd"],
  css: ["media", "import", "keyframes", "supports", "root"],
  html: [],
  json: ["true", "false", "null"],
};

const COMMENT: Record<Lang, [string, string] | null> = {
  javascript: ["//", ""], typescript: ["//", ""], java: ["//", ""], csharp: ["//", ""], cpp: ["//", ""], go: ["//", ""], rust: ["//", ""], php: ["//", ""],
  python: ["#", ""], bash: ["#", ""], sql: ["--", ""], css: ["/*", " */"], html: ["<!--", " -->"], json: null,
};

export function commentSyntax(lang: string): [string, string] | null {
  return isLang(lang) ? COMMENT[lang] : ["//", ""];
}

export function isLang(x: string): x is Lang {
  return (LANGUAGES as readonly string[]).includes(x);
}

/** Heuristic language guess from content. Returns null when nothing is convincing. */
export function detectLanguage(src: string): Lang | null {
  const s = src.trim();
  if (!s) return null;
  if (/^\s*[{[]/.test(s)) { try { JSON.parse(s); return "json"; } catch { /* not JSON */ } }
  if (/^package\s+\w+|\bfunc\s+\w*\(/.test(s)) return "go";
  if (/\bfn\s+\w+\s*\(|\blet\s+mut\b|\buse\s+std::/.test(s)) return "rust";
  if (/^\s*def\s+\w+\(|^\s*import\s+\w+\s*$|\bprint\(|:\s*$/m.test(s) && !/[;{]\s*$/m.test(s)) return "python";
  if (/<\?php/.test(s)) return "php";
  if (/^\s*<(!doctype|html|div|span|body)/i.test(s)) return "html";
  if (/\b(select|insert into|create table)\b/i.test(s)) return "sql";
  if (/^#!\/bin\/(ba)?sh|\bfi\b|\bdone\b/m.test(s)) return "bash";
  if (/#include\s*</.test(s) || /std::/.test(s)) return "cpp";
  if (/\bpublic\s+static\s+void\s+main|System\.out/.test(s)) return "java";
  if (/\bnamespace\s+\w+|Console\.WriteLine/.test(s)) return "csharp";
  if (/:\s*(string|number|boolean)\b|\binterface\s+\w+\s*\{/.test(s)) return "typescript";
  if (/\b(const|let|function)\b|=>/.test(s)) return "javascript";
  if (/[.#][\w-]+\s*\{[^}]*:[^}]*\}/.test(s)) return "css";
  return null;
}

export function tokenizeLine(line: string, lang: string): Tok[] {
  const L: Lang | null = isLang(lang) ? lang : null;
  const kws = new Set((L ? KEYWORDS[L] : []).map((k) => (L === "sql" ? k : k)));
  const ci = L === "sql";
  const out: Tok[] = [];
  const cs = L ? COMMENT[L] : null;
  const re = /(\s+)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(\d+(?:\.\d+)?)|([A-Za-z_][\w]*)|(.)/g;
  let m: RegExpExecArray | null;
  let i = 0;
  while (i < line.length) {
    if (cs && line.startsWith(cs[0], i)) { out.push({ k: "com", v: line.slice(i) }); break; }
    re.lastIndex = i;
    m = re.exec(line);
    if (!m || m.index !== i) { out.push({ k: "plain", v: line[i] ?? "" }); i += 1; continue; }
    const [all, ws, str, num, word] = m;
    if (ws) out.push({ k: "plain", v: all });
    else if (str) out.push({ k: "str", v: all });
    else if (num) out.push({ k: "num", v: all });
    else if (word) {
      const next = line[i + word.length];
      if (kws.has(ci ? word.toLowerCase() : word)) out.push({ k: "kw", v: word });
      else if (next === "(") out.push({ k: "fn", v: word });
      else if (/^[A-Z]/.test(word)) out.push({ k: "ty", v: word });
      else out.push({ k: "plain", v: word });
    } else out.push({ k: "plain", v: all });
    i += all.length;
  }
  return out;
}

export function tokenize(src: string, lang: string): Tok[][] {
  return src.replace(/\r\n?/g, "\n").split("\n").map((l) => tokenizeLine(l, lang));
}
