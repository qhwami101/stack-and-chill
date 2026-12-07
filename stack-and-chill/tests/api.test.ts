import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { ApiError, call } from "../src/data/api";
import { setMe } from "../src/data/session";
import type { Me } from "../src/data/types";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  setMe(null);
});

test("API writes include the session CSRF token and use same-origin credentials", async () => {
  const me: Me = {
    id: "user-1", email: "person@example.com", emailVerified: true, techName: "person", status: "active",
    restrictedUntil: null, verified: false, onboardingStep: 8, onboardingDone: true, isAdmin: false,
    csrf: "csrf-token", unread: { notifications: 0, messages: 0 }, deletionPending: null,
  };
  setMe(me);
  let init: RequestInit | undefined;
  globalThis.fetch = async (_input, options) => {
    init = options;
    return Response.json({ ok: true });
  };

  const result = await call<{ ok: boolean }>("POST", "/api/example", { value: 1 });
  assert.deepEqual(result, { ok: true });
  assert.equal(init?.credentials, "same-origin");
  assert.equal(init?.headers instanceof Headers ? init.headers.get("X-CSRF-Token") : null, "csrf-token");
  assert.equal(init?.headers instanceof Headers ? init.headers.get("Content-Type") : null, "application/json");
  assert.equal(init?.body, JSON.stringify({ value: 1 }));
});

test("API errors preserve server status, code, and account choices", async () => {
  globalThis.fetch = async () => Response.json({
    error: { message: "Choose an account.", code: "choose_account", accounts: ["first", "second"] },
  }, { status: 409 });

  await assert.rejects(call("POST", "/api/auth/login", {}), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 409);
    assert.equal(error.code, "choose_account");
    assert.deepEqual(error.accounts, ["first", "second"]);
    return true;
  });
});
