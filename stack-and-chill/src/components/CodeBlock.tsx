import { useMemo, useState } from "react";
import type { CodePayload } from "../data/types";
import { LANG_LABEL, isLang, tokenize } from "../lib/highlight";
import { WATERMARK, watermarkCode } from "../lib/watermark";
import { copyText } from "../lib/download";
import { ui } from "../lib/store";
import { IconButton } from "./ui";

const COLLAPSE_AT = 10;
type CodeTheme = "auto" | "light" | "dark";

/** Code is only ever rendered as text tokens. It is never executed, evaluated, or injected as HTML. */
export function CodeBlock({ code, startExpanded = false }: { code: CodePayload; startExpanded?: boolean }) {
  const lines = useMemo(() => tokenize(code.source, code.language), [code.source, code.language]);
  const [open, setOpen] = useState(startExpanded);
  const [theme, setTheme] = useState<CodeTheme>("auto");
  const [copied, setCopied] = useState(false);
  const long = lines.length > COLLAPSE_AT;
  const label = isLang(code.language) ? LANG_LABEL[code.language] : code.language;

  async function copy() {
    const ok = await copyText(watermarkCode(code.source, code.language));
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1600); ui.toast("Code copied with the Stack & Chill watermark", "good"); }
    else ui.toast("Couldn't access the clipboard. Select the code and copy it manually.", "bad");
  }
  const nextTheme: CodeTheme = theme === "auto" ? "light" : theme === "light" ? "dark" : "auto";

  return (
    <figure className={`code ${theme === "auto" ? "" : theme}`} style={{ margin: "var(--s-3) 0 0" }}>
      <div className="code-head">
        <span className="lang">{label}</span>
        <span className="code-title">{code.title}</span>
        {code.revision > 1 ? <span className="rev">rev {code.revision}</span> : null}
        <span className="spacer" />
        <IconButton name={theme === "dark" ? "moon" : "sun"} label={`Code theme: ${theme}. Switch to ${nextTheme}`} onClick={() => setTheme(nextTheme)} size={18} />
        <IconButton name={copied ? "check" : "copy"} label="Copy code" onClick={copy} size={18} />
        <span className="wm" aria-hidden="true">{WATERMARK}</span>
      </div>
      {code.description ? <p className="code-desc">{code.description}</p> : null}
      <pre className={long && !open ? "clamped" : ""} tabIndex={0} aria-label={`${code.title}, ${lines.length} lines of ${label}`}>
        <code>
          {lines.map((toks, i) => (
            <div className="ln" key={i}>
              <i aria-hidden="true">{i + 1}</i>
              <span>{toks.length === 0 ? "​" : toks.map((t, j) => (t.k === "plain" ? t.v : <span key={j} className={`t-${t.k}`}>{t.v}</span>))}</span>
            </div>
          ))}
        </code>
      </pre>
      {long ? <div className="code-foot"><button type="button" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Show less" : `Show all ${lines.length} lines`}</button></div> : null}
    </figure>
  );
}
