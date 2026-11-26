import type { AvatarConfig } from "../data/types";
import { ACCESSORY, BACKGROUND, BROWS, EFFECT, EYES, FACE, FACIAL, GLASSES, HAIR, HAIR_COLOR, HEADWEAR, MOUTH, NOSE, SKIN, TOP, avatarLabel } from "../lib/avatarParts";

const id = (list: { id: string }[], i: number) => list[i]?.id ?? list[0]?.id ?? "";
const col = (list: { color?: string }[], i: number) => list[i]?.color ?? "#888";

function shade(hex: string, amt: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v + amt)));
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => f(v).toString(16).padStart(2, "0")).join("")}`;
}

interface Props {
  cfg: AvatarConfig;
  size?: number;
  /** Idle blink + sway. Off by default so long feeds stay calm and cheap; reduced-motion also disables it in CSS. */
  animate?: boolean;
  mood?: "neutral" | "happy" | "celebrate";
  label?: string;
  ring?: boolean;
}

/** One renderer for every surface (feed, comments, messages, profile) so the avatar is always identical. */
export function Avatar({ cfg, size = 40, animate = false, mood = "neutral", label, ring = false }: Props) {
  if (cfg.photo) return <img className="av-photo" src={`/media/${cfg.photo}`} width={size} height={size} alt={label ?? ""} loading="lazy" decoding="async" style={ring ? { boxShadow: "0 0 0 2px var(--surface), 0 0 0 4px var(--accent)" } : undefined} />;
  const skin = col(SKIN, cfg.skin);
  const skinD = shade(skin, -28);
  const hair = col(HAIR_COLOR, cfg.hairColor);
  const top = col(TOP, cfg.top);
  const bg = col(BACKGROUND, cfg.bg);
  const face = id(FACE, cfg.face);
  const eyes = id(EYES, cfg.eyes);
  const brows = id(BROWS, cfg.brows);
  const nose = id(NOSE, cfg.nose);
  const mouth = mood === "happy" || mood === "celebrate" ? "grin" : id(MOUTH, cfg.mouth);
  const hairStyle = id(HAIR, cfg.hair);
  const facial = id(FACIAL, cfg.facial);
  const glasses = id(GLASSES, cfg.glasses);
  const head = id(HEADWEAR, cfg.headwear);
  const acc = id(ACCESSORY, cfg.accessory);
  const fx = id(EFFECT, cfg.effect);
  const topId = id(TOP, cfg.top);
  const uid = `av${cfg.skin}${cfg.hair}${cfg.bg}${cfg.top}${cfg.face}${size}`;

  const faceShape =
    face === "round" ? <circle cx="50" cy="46" r="23" fill={skin} /> :
    face === "square" ? <rect x="28" y="22" width="44" height="48" rx="13" fill={skin} /> :
    face === "heart" ? <path d="M28 40c0-13 9-20 22-20s22 7 22 20c0 14-9 30-22 30S28 54 28 40z" fill={skin} /> :
    <ellipse cx="50" cy="46" rx="21" ry="25" fill={skin} />;

  const eyeEls = (() => {
    const lx = 41, rx = 59, y = 46;
    if (glasses === "shades" || glasses === "visor") return null;
    if (eyes === "happy") return <g stroke="#16161a" strokeWidth="2.4" fill="none" strokeLinecap="round"><path d={`M${lx - 4} ${y + 1}q4-5 8 0`} /><path d={`M${rx - 4} ${y + 1}q4-5 8 0`} /></g>;
    if (eyes === "sleepy") return <g stroke="#16161a" strokeWidth="2.4" strokeLinecap="round"><path d={`M${lx - 4} ${y}h8`} /><path d={`M${rx - 4} ${y}h8`} /></g>;
    const r = eyes === "wide" ? 3.6 : eyes === "round" ? 3 : 2.2;
    return <g className={animate ? "av-blink" : undefined} fill="#16161a"><circle cx={lx} cy={y} r={r} /><circle cx={rx} cy={y} r={r} /></g>;
  })();

  const browY = brows === "thick" ? 37.5 : 38;
  const browEls = (
    <g stroke={shade(hair, -10)} strokeWidth={brows === "thick" ? 3.6 : 2.4} strokeLinecap="round" fill="none">
      {brows === "arched" ? <><path d="M36 39q5-5 10 0" /><path d="M54 39q5-5 10 0" /></> :
       brows === "angled" ? <><path d="M36 40l10-3" /><path d="M64 40l-10-3" /></> :
       <><path d={`M36 ${browY}h10`} /><path d={`M54 ${browY}h10`} /></>}
    </g>
  );

  const noseEl = nose === "long" ? <path d="M50 46v10q-3 2-5 0" stroke={skinD} strokeWidth="2" fill="none" strokeLinecap="round" /> :
    nose === "dot" ? <circle cx="50" cy="54" r="2" fill={skinD} /> : <path d="M47 55q3 2 6 0" stroke={skinD} strokeWidth="2" fill="none" strokeLinecap="round" />;

  const mouthEl = mouth === "grin" ? <path d="M42 59q8 9 16 0z" fill="#fff" stroke="#16161a" strokeWidth="2" strokeLinejoin="round" /> :
    mouth === "open" ? <ellipse cx="50" cy="62" rx="4.5" ry="3.5" fill="#7f1d1d" /> :
    mouth === "smirk" ? <path d="M43 61q6 2 13-3" stroke="#16161a" strokeWidth="2.4" fill="none" strokeLinecap="round" /> :
    mouth === "neutral" ? <path d="M44 61h12" stroke="#16161a" strokeWidth="2.4" strokeLinecap="round" /> :
    <path d="M43 59q7 7 14 0" stroke="#16161a" strokeWidth="2.4" fill="none" strokeLinecap="round" />;

  const hairBack = hairStyle === "long" ? <path d="M26 46c-2-24 10-30 24-30s26 6 24 30c0 14 2 26 4 32H22c2-6 4-18 4-32z" fill={hair} /> :
    hairStyle === "bob" ? <path d="M26 44c0-20 10-27 24-27s24 7 24 27v18H26z" fill={hair} /> :
    hairStyle === "bun" ? <circle cx="50" cy="14" r="9" fill={hair} /> : null;

  const hairFront = hairStyle === "short" ? <path d="M28 40c-2-16 8-24 22-24s24 8 22 24c-4-8-10-12-22-12s-18 4-22 12z" fill={hair} /> :
    hairStyle === "buzz" ? <path d="M29 38c0-12 9-19 21-19s21 7 21 19c-5-6-11-9-21-9s-16 3-21 9z" fill={hair} opacity="0.9" /> :
    hairStyle === "long" || hairStyle === "bob" ? <path d="M28 42c0-14 8-22 22-22s22 8 22 22c-3-6-8-11-14-12-8 3-16 3-20-1-4 2-8 6-10 13z" fill={hair} /> :
    hairStyle === "bun" ? <path d="M28 40c0-14 9-21 22-21s22 7 22 21c-5-6-12-9-22-9s-17 3-22 9z" fill={hair} /> :
    hairStyle === "curly" ? <g fill={hair}>{[30, 38, 46, 54, 62, 70].map((x, i) => <circle key={x} cx={x} cy={i % 2 ? 26 : 29} r="8" />)}<rect x="28" y="30" width="44" height="8" /></g> :
    hairStyle === "spiky" ? <path d="M28 38l4-18 8 10 6-16 6 16 8-10 4 18c-6-5-12-7-18-7s-12 2-18 7z" fill={hair} /> : null;

  const facialEl = facial === "stubble" ? <path d="M33 56c2 12 10 17 17 17s15-5 17-17c-5 7-11 9-17 9s-12-2-17-9z" fill={hair} opacity="0.35" /> :
    facial === "mustache" ? <path d="M40 57q5-4 10 0q5-4 10 0q-5 4-10 2q-5 2-10-2z" fill={hair} /> :
    facial === "beard" ? <path d="M31 54c0 14 8 22 19 22s19-8 19-22c-4 6-8 8-12 8-3-3-11-3-14 0-4 0-8-2-12-8z" fill={hair} /> :
    facial === "goatee" ? <path d="M44 66q6 10 12 0q-6 3-12 0z" fill={hair} /> : null;

  const glassEl = glasses === "round" ? <g fill="none" stroke="#16161a" strokeWidth="2"><circle cx="41" cy="46" r="7.5" /><circle cx="59" cy="46" r="7.5" /><path d="M48.5 46h3" /></g> :
    glasses === "square" ? <g fill="none" stroke="#16161a" strokeWidth="2"><rect x="33" y="40" width="15" height="12" rx="3" /><rect x="52" y="40" width="15" height="12" rx="3" /><path d="M48 45h4" /></g> :
    glasses === "shades" ? <g fill="#16161a"><rect x="32" y="40" width="17" height="11" rx="4" /><rect x="51" y="40" width="17" height="11" rx="4" /><rect x="48" y="43" width="4" height="2" /></g> :
    glasses === "visor" ? <g><rect x="30" y="40" width="40" height="11" rx="5.5" fill="#22d3ee" opacity="0.8" /><rect x="30" y="40" width="40" height="11" rx="5.5" fill="none" stroke="#0e7490" strokeWidth="1.6" /></g> : null;

  const headEl = head === "beanie" ? <g><path d="M27 34c0-14 10-20 23-20s23 6 23 20z" fill="#be123c" /><rect x="26" y="31" width="48" height="7" rx="3.5" fill="#9f1239" /></g> :
    head === "cap" ? <g><path d="M28 34c0-14 9-19 22-19s22 5 22 19z" fill="#1d4ed8" /><path d="M46 34h34q0 5-8 5H46z" fill="#1e40af" /></g> :
    head === "headphones" ? <g><path d="M27 48c-3-26 8-34 23-34s26 8 23 34" fill="none" stroke="#27272f" strokeWidth="4" /><rect x="22" y="42" width="9" height="16" rx="4" fill="#27272f" /><rect x="69" y="42" width="9" height="16" rx="4" fill="#27272f" /></g> :
    head === "headband" ? <rect x="28" y="30" width="44" height="5" rx="2.5" fill="#f59e0b" /> : null;

  const topEl = (
    <g>
      <path d={topId === "tank" ? "M30 100c0-14 6-22 20-22s20 8 20 22z" : "M12 100c1-16 12-24 38-24s37 8 38 24z"} fill={top} />
      {topId === "hoodie" ? <path d="M36 78q14 12 28 0M44 84v10M56 84v10" stroke={shade(top, 40)} strokeWidth="2" fill="none" strokeLinecap="round" /> : null}
      {topId === "blazer" ? <path d="M50 78l-9 22M50 78l9 22M50 78v22" stroke={shade(top, 45)} strokeWidth="2" fill="none" /> : null}
      {topId === "turtleneck" ? <rect x="41" y="70" width="18" height="9" rx="4" fill={shade(top, 25)} /> : null}
      {topId === "devtee" ? <text x="50" y="94" textAnchor="middle" fontSize="11" fontWeight="700" fill="#fff" fontFamily="ui-monospace,monospace">{"</>"}</text> : null}
    </g>
  );

  const accEl = acc === "studs" ? <g fill="#fcd34d"><circle cx="28.5" cy="52" r="2" /><circle cx="71.5" cy="52" r="2" /></g> :
    acc === "lanyard" ? <path d="M40 76l10 22 10-22M50 98v5" stroke="#f97316" strokeWidth="3" fill="none" /> :
    acc === "pin" ? <circle cx="64" cy="90" r="3.2" fill="#fcd34d" stroke="#92400e" strokeWidth="1" /> : null;

  const fxEl = fx === "glow" ? <circle cx="50" cy="50" r="47" fill="none" stroke="#fff" strokeOpacity="0.55" strokeWidth="3" /> :
    fx === "code" ? <g fill="#86efac" fillOpacity="0.55" fontSize="7" fontFamily="ui-monospace,monospace">{[8, 22, 78, 90].map((x, i) => <text key={x} x={x} y={14 + i * 18}>{i % 2 ? "01" : "</>"}</text>)}</g> :
    fx === "sparkle" ? <g fill="#fff" fillOpacity="0.85">{[[14, 20], [86, 28], [80, 70], [18, 76]].map(([x, y]) => <path key={`${x}${y}`} d={`M${x} ${(y ?? 0) - 4}l1.3 2.7 2.7 1.3-2.7 1.3L${x} ${(y ?? 0) + 4}l-1.3-2.7-2.7-1.3 2.7-1.3z`} />)}</g> :
    fx === "circuit" ? <path d="M0 80h22l6-8h10M100 24H80l-6 8H64M0 30h14l5 6" stroke="#fff" strokeOpacity="0.4" strokeWidth="1.5" fill="none" /> : null;

  const cls = ["avatar", animate ? "av-idle" : "", mood === "celebrate" ? "av-cheer" : ""].filter(Boolean).join(" ");
  return (
    <svg className={cls} width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={label ?? avatarLabel(cfg)} style={ring ? { borderRadius: "50%", boxShadow: "0 0 0 2px var(--surface), 0 0 0 4px var(--accent)" } : { borderRadius: "50%" }}>
      <defs><clipPath id={`${uid}c`}><circle cx="50" cy="50" r="50" /></clipPath></defs>
      <g clipPath={`url(#${uid}c)`}>
        <rect width="100" height="100" fill={bg} />
        <circle cx="50" cy="110" r="70" fill="#fff" fillOpacity="0.08" />
        {fxEl}
        <g className="av-body">
          {hairBack}
          {topEl}
          <rect x="43" y="62" width="14" height="16" rx="5" fill={skinD} />
          {faceShape}
          {acc === "studs" ? accEl : null}
          {browEls}{eyeEls}{noseEl}{mouthEl}{facialEl}{glassEl}{hairFront}{headEl}
          {acc !== "studs" ? accEl : null}
          {mood === "celebrate" ? <g fill="#fcd34d"><circle cx="18" cy="18" r="2.5" /><circle cx="84" cy="14" r="2" /><circle cx="90" cy="40" r="2.5" /></g> : null}
        </g>
      </g>
    </svg>
  );
}
