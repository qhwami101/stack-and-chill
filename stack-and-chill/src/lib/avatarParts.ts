import type { AvatarConfig, Presentation } from "../data/types";

export interface Opt {
  id: string;
  label: string;
  color?: string;
}

export const SKIN: Opt[] = [
  { id: "s0", label: "Porcelain", color: "#f6d9c3" },
  { id: "s1", label: "Sand", color: "#e8b98f" },
  { id: "s2", label: "Honey", color: "#d29a6a" },
  { id: "s3", label: "Bronze", color: "#a86f45" },
  { id: "s4", label: "Umber", color: "#7a4a2d" },
  { id: "s5", label: "Espresso", color: "#4e2e1e" },
];

export const FACE: Opt[] = [
  { id: "oval", label: "Oval" },
  { id: "round", label: "Round" },
  { id: "square", label: "Square" },
  { id: "heart", label: "Heart" },
];

export const EYES: Opt[] = [
  { id: "dot", label: "Dots" },
  { id: "round", label: "Round" },
  { id: "sleepy", label: "Relaxed" },
  { id: "wide", label: "Wide" },
  { id: "happy", label: "Smiling" },
];

export const BROWS: Opt[] = [
  { id: "flat", label: "Flat" },
  { id: "arched", label: "Arched" },
  { id: "thick", label: "Thick" },
  { id: "angled", label: "Focused" },
];

export const NOSE: Opt[] = [
  { id: "small", label: "Small" },
  { id: "dot", label: "Soft" },
  { id: "long", label: "Defined" },
];

export const MOUTH: Opt[] = [
  { id: "smile", label: "Smile" },
  { id: "grin", label: "Grin" },
  { id: "neutral", label: "Neutral" },
  { id: "smirk", label: "Smirk" },
  { id: "open", label: "Open" },
];

export const HAIR: Opt[] = [
  { id: "none", label: "Bald" },
  { id: "short", label: "Short" },
  { id: "buzz", label: "Buzz cut" },
  { id: "long", label: "Long" },
  { id: "bob", label: "Bob" },
  { id: "curly", label: "Curly" },
  { id: "bun", label: "Bun" },
  { id: "spiky", label: "Spiky" },
];

export const HAIR_COLOR: Opt[] = [
  { id: "h0", label: "Jet", color: "#1a1a20" },
  { id: "h1", label: "Brown", color: "#4a2f1d" },
  { id: "h2", label: "Chestnut", color: "#7a4a2a" },
  { id: "h3", label: "Blonde", color: "#d9b25f" },
  { id: "h4", label: "Ginger", color: "#b5532a" },
  { id: "h5", label: "Silver", color: "#b9bcc6" },
  { id: "h6", label: "Teal", color: "#14b8a6" },
  { id: "h7", label: "Violet", color: "#8b5cf6" },
];

export const FACIAL: Opt[] = [
  { id: "none", label: "None" },
  { id: "stubble", label: "Stubble" },
  { id: "mustache", label: "Mustache" },
  { id: "beard", label: "Beard" },
  { id: "goatee", label: "Goatee" },
];

export const TOP: Opt[] = [
  { id: "tee", label: "T-shirt", color: "#334155" },
  { id: "hoodie", label: "Hoodie", color: "#6d28d9" },
  { id: "blazer", label: "Blazer", color: "#1f2937" },
  { id: "turtleneck", label: "Turtleneck", color: "#0f766e" },
  { id: "devtee", label: "Dev tee", color: "#be185d" },
  { id: "tank", label: "Tank top", color: "#b45309" },
];

export const ACCESSORY: Opt[] = [
  { id: "none", label: "None" },
  { id: "studs", label: "Ear studs" },
  { id: "lanyard", label: "Conference lanyard" },
  { id: "pin", label: "Enamel pin" },
];

export const GLASSES: Opt[] = [
  { id: "none", label: "None" },
  { id: "round", label: "Round frames" },
  { id: "square", label: "Square frames" },
  { id: "shades", label: "Sunglasses" },
  { id: "visor", label: "AR visor" },
];

export const HEADWEAR: Opt[] = [
  { id: "none", label: "None" },
  { id: "beanie", label: "Beanie" },
  { id: "cap", label: "Cap" },
  { id: "headphones", label: "Headphones" },
  { id: "headband", label: "Headband" },
];

export const BACKGROUND: Opt[] = [
  { id: "b0", label: "Dusk", color: "#312e81" },
  { id: "b1", label: "Lagoon", color: "#0f766e" },
  { id: "b2", label: "Ember", color: "#9a3412" },
  { id: "b3", label: "Graphite", color: "#27272f" },
  { id: "b4", label: "Orchid", color: "#86198f" },
  { id: "b5", label: "Meadow", color: "#3f6212" },
];

export const EFFECT: Opt[] = [
  { id: "none", label: "None" },
  { id: "glow", label: "Glow ring" },
  { id: "code", label: "Code rain" },
  { id: "sparkle", label: "Sparkles" },
  { id: "circuit", label: "Circuit lines" },
];

export type PartKey = Exclude<keyof AvatarConfig, "presentation" | "photo">;

export interface Category {
  key: PartKey;
  label: string;
  options: Opt[];
  swatch?: boolean;
}

export const CATEGORIES: Category[] = [
  { key: "skin", label: "Skin tone", options: SKIN, swatch: true },
  { key: "face", label: "Face shape", options: FACE },
  { key: "eyes", label: "Eyes", options: EYES },
  { key: "brows", label: "Eyebrows", options: BROWS },
  { key: "nose", label: "Nose", options: NOSE },
  { key: "mouth", label: "Mouth", options: MOUTH },
  { key: "hair", label: "Hairstyle", options: HAIR },
  { key: "hairColor", label: "Hair color", options: HAIR_COLOR, swatch: true },
  { key: "facial", label: "Facial hair", options: FACIAL },
  { key: "top", label: "Clothing", options: TOP, swatch: true },
  { key: "glasses", label: "Glasses", options: GLASSES },
  { key: "headwear", label: "Headwear", options: HEADWEAR },
  { key: "accessory", label: "Accessories", options: ACCESSORY },
  { key: "bg", label: "Background", options: BACKGROUND, swatch: true },
  { key: "effect", label: "Tech effect", options: EFFECT },
];

/** Presentation only picks a *starting point*. Every part stays freely selectable afterwards. */
export function defaultsFor(p: Presentation): AvatarConfig {
  const base: AvatarConfig = {
    presentation: p, skin: 1, face: 0, eyes: 1, brows: 1, nose: 0, mouth: 0,
    hair: 1, hairColor: 1, facial: 0, top: 0, accessory: 0, glasses: 0, headwear: 0, bg: 0, effect: 0,
  };
  if (p === "masculine") return { ...base, face: 2, brows: 2, hair: 1, facial: 1, top: 0, nose: 2 };
  if (p === "feminine") return { ...base, face: 3, brows: 1, hair: 3, hairColor: 2, top: 3, accessory: 1, mouth: 0 };
  return { ...base, face: 1, hair: 4, hairColor: 6, top: 1, glasses: 1 };
}

export function countOf(key: PartKey): number {
  const cat = CATEGORIES.find((c) => c.key === key);
  return cat ? cat.options.length : 0;
}

/** Return `cfg` with every index clamped to a valid option. Server-side validation must do the same. */
export function sanitizeAvatar(input: unknown): AvatarConfig {
  const fallback = defaultsFor("neutral");
  if (typeof input !== "object" || input === null) return fallback;
  const src = input as Record<string, unknown>;
  const pres: Presentation =
    src.presentation === "masculine" || src.presentation === "feminine" || src.presentation === "neutral"
      ? src.presentation
      : "neutral";
  const out: AvatarConfig = { ...defaultsFor(pres) };
  for (const cat of CATEGORIES) {
    const v = src[cat.key];
    if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < cat.options.length) {
      out[cat.key] = v;
    }
  }
  if (typeof src.photo === "string" && /^[0-9a-f-]{36}$/i.test(src.photo)) out.photo = src.photo;
  return out;
}

export function randomAvatar(rng: () => number = Math.random): AvatarConfig {
  const pres = (["masculine", "feminine", "neutral"] as const)[Math.floor(rng() * 3)] ?? "neutral";
  const out: AvatarConfig = { ...defaultsFor(pres) };
  for (const cat of CATEGORIES) out[cat.key] = Math.floor(rng() * cat.options.length);
  return out;
}

export function avatarLabel(cfg: AvatarConfig): string {
  const pick = (k: PartKey, list: Opt[]) => list[cfg[k]]?.label ?? "";
  return `Avatar: ${pick("hair", HAIR).toLowerCase()} hair, ${pick("skin", SKIN).toLowerCase()} skin tone, ${pick("top", TOP).toLowerCase()}`;
}
