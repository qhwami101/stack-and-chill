import { parseRich, safeHref } from "../lib/format";
import { Link } from "./ui";

/** Renders the allow-listed markup as React text nodes. No HTML is ever parsed from user input. */
export function RichText({ text }: { text: string }) {
  return (
    <>
      {parseRich(text).map((p, i) => {
        switch (p.t) {
          case "bold": return <strong key={i}>{p.v}</strong>;
          case "em": return <em key={i}>{p.v}</em>;
          case "code": return <code key={i}>{p.v}</code>;
          case "tag": return <Link key={i} to={`/explore?q=${encodeURIComponent("#" + p.v)}`} className="tag">#{p.v}</Link>;
          case "mention": return <Link key={i} to={`/u/${encodeURIComponent(p.v)}`} className="tag">@{p.v}</Link>;
          case "link": {
            const href = safeHref(p.v);
            return href ? <a key={i} href={href} target="_blank" rel="noopener noreferrer nofollow ugc">{p.v}</a> : <span key={i}>{p.v}</span>;
          }
          default: return <span key={i}>{p.v}</span>;
        }
      })}
    </>
  );
}
