import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emailWriteBlocked, type ExistingContactLookup } from "./contact-dedupe";

const none: ExistingContactLookup = { status: "none" };
const one: ExistingContactLookup = { status: "one", contact: { id: "self" } };
const other: ExistingContactLookup = { status: "one", contact: { id: "other" } };
const many: ExistingContactLookup = { status: "many", contacts: [{ id: "a" }, { id: "b" }] };
const error: ExistingContactLookup = { status: "error" };

describe("email write ownership", () => {
  it("allows an address nobody has, or one this contact already has", () => {
    assert.equal(emailWriteBlocked(none, "self"), false);
    assert.equal(emailWriteBlocked(one, "self"), false);
  });

  it("blocks an address that belongs to someone else, or a lookup that is not sure", () => {
    assert.equal(emailWriteBlocked(other, "self"), true);
    assert.equal(emailWriteBlocked(many, "self"), true);
    assert.equal(emailWriteBlocked(error, "self"), true);
    assert.equal(emailWriteBlocked(one, null), true);
  });
});
