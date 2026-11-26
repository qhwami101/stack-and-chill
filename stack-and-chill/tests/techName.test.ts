import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeTechName, validateTechName } from "../src/lib/techName";

test("accepts the spec's example names", () => {
  for (const n of ["ByteWizard", "CyberNia", "CodeNomad", "PixelArchitect", "StackPilot", "QuantumDev"]) assert.equal(validateTechName(n).valid, true, n);
});
test("normalises case so uniqueness can't be bypassed", () => {
  assert.equal(normalizeTechName("  ByteWizard "), "bytewizard");
  assert.equal(validateTechName("BYTEWIZARD").normalized, validateTechName("bytewizard").normalized);
});
test("rejects length, charset and double underscore violations", () => {
  for (const n of ["ab", "a".repeat(21), "1abc", "has space", "emoji😀name", "a__b", "dash-name", ""]) assert.equal(validateTechName(n).valid, false, n);
});
test("blocks homoglyph impersonation (Cyrillic а) and invisible characters", () => {
  assert.equal(validateTechName("Cyberпia").valid, false);
  assert.equal(validateTechName("Byte​Wizard").valid, false);
  assert.equal(validateTechName("аdmin").valid, false);
});
test("blocks reserved and staff-like names", () => {
  for (const n of ["admin", "Admin", "ADMIN_1", "support", "Ascend", "ascend_official9", "staff", "root", "settings"]) assert.equal(validateTechName(n).valid, false, n);
});
