import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildAccountIdentity,
  foreignEmailBlocked,
  foreignPhoneReason,
  foreignSignatureTextBlocked,
  scrubForeignAssignment,
} from "./owner-block";

const identity = buildAccountIdentity({
  ownerName: "Thomas Rector",
  ownerEmail: "tom@thumbprint.com",
  contacts: [
    {
      full_name: "Thomas Rector",
      email: "tom@thumbprint.com",
      is_self: true,
      phone: "+1 317-731-3585",
      phones: [{ number: "+1 317-703-3449", label: "office" }],
      job_title: "CEO",
    },
    {
      full_name: "Molly Richardson",
      email: "molly@thumbprint.com",
      phone: "317-703-3449",
      job_title: "Assistant General Manager",
    },
  ],
});

const stranger = { name: "Jennifer Seavers", emails: ["jennifer@example.com"] };

describe("owner and switchboard numbers", () => {
  it("blocks Tom's mobile and Thumbprint's main line on anyone else", () => {
    assert.equal(foreignPhoneReason(identity, "+1 317-731-3585", stranger), "owner_phone");
    assert.equal(foreignPhoneReason(identity, "317.703.3449", stranger), "company_switchboard");
    assert.equal(foreignPhoneReason(identity, "(317) 731-3585", { name: "Thomas Rector", emails: ["tom@thumbprint.com"] }), null);
  });

  it("blocks Tom's email on another contact and keeps a stranger's own address", () => {
    assert.equal(foreignEmailBlocked(identity, "Tom@Thumbprint.com", stranger), true);
    assert.equal(foreignEmailBlocked(identity, "jennifer@example.com", stranger), false);
  });
});

describe("signature lines stored as company or title", () => {
  it("rejects the owner's and Molly's signature text on a recipient", () => {
    assert.equal(foreignSignatureTextBlocked(identity, "CEO / Thomas Rector", stranger), true);
    assert.equal(
      foreignSignatureTextBlocked(identity, "Molly Richardson | Assistant General Manager", { name: "Tim Sito" }),
      true
    );
    assert.equal(
      foreignSignatureTextBlocked(identity, "Molly Richardson | Assistant General Manager", { name: "Molly Richardson" }),
      false
    );
    assert.equal(foreignSignatureTextBlocked(identity, "Thumbprint", stranger), false);
  });

  it("drops the blocked phone, email, and signature line before a Google push", () => {
    const scrubbed = scrubForeignAssignment(
      {
        phone: "317-731-3585",
        phones: [{ number: "317-703-3449", label: "mobile" }],
        email: "tom@thumbprint.com",
        company: "CEO / Thomas Rector",
        job_title: "Molly Richardson | Assistant General Manager",
      },
      identity,
      stranger
    );
    assert.equal(scrubbed.phone, undefined);
    assert.deepEqual(scrubbed.phones, []);
    assert.equal(scrubbed.email, undefined);
    assert.equal(scrubbed.company, undefined);
    assert.equal(scrubbed.job_title, undefined);
  });
});
