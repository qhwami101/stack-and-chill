/**
 * Development seed: a handful of SYNTHETIC accounts and posts so the UI isn't empty. Refuses to run in production.
 * The accounts have random, discarded passwords, so nobody can sign in as them. Sign up with your own e-mail to use the app.
 */
import { randomBytes } from "node:crypto";
import { loadConfig } from "../server/config";
import { createApp } from "../server/app";
import { hashPassword } from "../server/security/password";
import { newId, nowIso } from "../server/lib/util";
import { claimTechName, updateProfile, setFollow, setOnboarding } from "../server/services/users";
import { createDefaultAvatar, saveAvatar } from "../server/services/avatar";
import { createSession, resolveSession } from "../server/services/auth";
import { createPost, addComment, react } from "../server/services/posts";
import { randomAvatar } from "../src/lib/avatarParts";

const cfg = loadConfig();
if (cfg.env === "production") { console.error("Refusing to seed a production database."); process.exit(1); }
const app = createApp({ ...cfg, runJobs: false });
const core = app.core;
if ((core.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM users")?.c ?? 0) > 0) { console.log("Database already has users; skipping seed."); await app.close(); process.exit(0); }

const PEOPLE: [string, string, string, string[]][] = [
  ["nia_codes", "Nia Okafor", "Backend engineer. Go, Postgres, and too many side projects.", ["go", "postgres", "distributed systems"]],
  ["kofi_dev", "Kofi Mensah", "Frontend developer in Accra. Accessibility first.", ["typescript", "react", "a11y"]],
  ["ravi_rust", "Ravi Nair", "Systems programmer. Rust, embedded, tiny binaries.", ["rust", "embedded"]],
  ["lena_ml", "Lena Fischer", "ML engineer. Evaluating models so you don't have to.", ["python", "pytorch", "mlops"]],
  ["omar_ops", "Omar Haddad", "Platform engineer. Kubernetes survivor.", ["kubernetes", "terraform", "linux"]],
  ["mei_ui", "Mei Tanaka", "Design engineer bridging Figma and the DOM.", ["css", "design systems", "svg"]],
];
const client = { ip: "127.0.0.1", userAgent: "seed" };
const ids: string[] = [];
for (const [tn, name, bio, skills] of PEOPLE) {
  const id = newId(); const now = nowIso();
  const hash = await hashPassword(randomBytes(24).toString("hex"), cfg.scrypt);
  core.db.run("INSERT INTO users(id, email, password_hash, email_verified_at, created_at, last_seen_at) VALUES (?,?,?,?,?,?)", id, `${tn}@seed.invalid`, hash, now, now, now);
  core.db.run("INSERT INTO auth_identities(id, user_id, provider, provider_user_id, created_at) VALUES (?,?,?,?,?)", newId(), id, "password", id, now);
  core.db.run("INSERT INTO profiles(user_id, updated_at) VALUES (?,?)", id, now);
  createDefaultAvatar(core.db, id); saveAvatar(core.db, id, randomAvatar());
  claimTechName(core, id, tn); updateProfile(core, id, { displayName: name, bio, skills, languages: skills.slice(0, 1), links: [] }); setOnboarding(core, id, { step: 8, complete: true });
  ids.push(id);
}
const authed = ids.map((id) => resolveSession(core, createSession(core, id, client).token)!);
const A = (i: number) => authed[i]!;
for (let i = 0; i < ids.length; i++) for (let j = 0; j < ids.length; j++) if (i !== j && (i + j) % 2 === 0) setFollow(core, ids[i]!, ids[j]!, true);

const p1 = createPost(core, A(0), { kind: "code", body: "Bounded worker pool in Go. #go #concurrency", code: { title: "Worker pool with context", language: "go", source: "func Run(ctx context.Context, jobs <-chan Job, n int) {\n\tvar wg sync.WaitGroup\n\tfor i := 0; i < n; i++ {\n\t\twg.Add(1)\n\t\tgo func() {\n\t\t\tdefer wg.Done()\n\t\t\tfor {\n\t\t\t\tselect {\n\t\t\t\tcase <-ctx.Done():\n\t\t\t\t\treturn\n\t\t\t\tcase j, ok := <-jobs:\n\t\t\t\t\tif !ok {\n\t\t\t\t\t\treturn\n\t\t\t\t\t}\n\t\t\t\t\tj.Do()\n\t\t\t\t}\n\t\t\t}\n\t\t}()\n\t}\n\twg.Wait()\n}" } });
createPost(core, A(1), { kind: "text", body: "Reminder: focus rings are not optional. If you can't tab through your UI, it isn't finished. #a11y" });
createPost(core, A(2), { kind: "project", body: "Shipping a tiny allocator. #rust", project: { name: "bumpalo-lite", summary: "A 200-line arena allocator for no_std targets.", stack: ["rust", "no_std"] } });
createPost(core, A(3), { kind: "question", body: "How do you track eval drift between model versions without a huge labelled set? #mlops" });
createPost(core, A(4), { kind: "text", body: "Pod restarts are a symptom. Read the events before you scale the deployment. #kubernetes" });
createPost(core, A(5), { kind: "meme", body: "", meme: { alt: "Two panels: confident CSS, then z-index 9999.", panels: [{ caption: "It's just one small CSS change", mood: "smug" }, { caption: "z-index: 9999", mood: "panic" }] } });
addComment(core, A(1), p1.id, "Nice. I'd add a note about the closed-channel case.", null);
react(core, A(2), p1.id, "fire"); react(core, A(3), p1.id, "like");
console.log(`Seeded ${ids.length} synthetic accounts and sample posts. They cannot be signed into.`);
await app.close();
