import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

export interface ScryptParams { N: number; r: number; p: number }

const KEYLEN = 32;
const derive = (password: string, salt: Buffer, p: ScryptParams) =>
  new Promise<Buffer>((resolve, reject) => {
    const opts: ScryptOptions = { N: p.N, r: p.r, p: p.p, maxmem: 256 * p.N * p.r + 1024 * 1024 };
    scrypt(password.normalize("NFKC"), salt, KEYLEN, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });

/** Format: scrypt$N$r$p$saltB64$hashB64. Parameters travel with the hash so cost can be raised later (see needsRehash). */
export async function hashPassword(password: string, p: ScryptParams): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, p);
  return `scrypt$${p.N}$${p.r}$${p.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, N, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const params = { N: Number(N), r: Number(r), p: Number(p) };
  if (!Number.isInteger(params.N) || params.N < 1024 || params.N > 1 << 20) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = await derive(password, Buffer.from(saltB64, "base64"), params);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function needsRehash(stored: string, target: ScryptParams): boolean {
  const [, N] = stored.split("$");
  return Number(N) < target.N;
}

/** A syntactically valid hash of a random password, verified when the account doesn't exist so timing doesn't reveal it. */
let dummy: Promise<string> | null = null;
export function dummyHash(p: ScryptParams): Promise<string> {
  dummy ??= hashPassword(randomBytes(12).toString("hex"), p);
  return dummy;
}

const COMMON = new Set(["password", "password1", "password123", "123456789", "1234567890", "qwertyuiop", "iloveyou12", "letmein123", "welcome123", "admin12345", "changeme123", "ascend12345", "11111111111", "abcdefghij"]);

/** Policy check. Returns a user-facing reason or null. Min length comes from platform settings. */
export function passwordPolicy(password: string, opts: { minLength: number; email?: string; techName?: string | null }): string | null {
  if (password.length < opts.minLength) return `Use at least ${opts.minLength} characters.`;
  if (password.length > 200) return "Password is too long (max 200 characters).";
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password)) return "That password is too common. Choose something less guessable.";
  const local = opts.email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 4 && lower.includes(local)) return "Don't include your email address in your password.";
  if (opts.techName && opts.techName.length >= 4 && lower.includes(opts.techName.toLowerCase())) return "Don't include your Tech Name in your password.";
  return null;
}
