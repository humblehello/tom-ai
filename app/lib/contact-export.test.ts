import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { contactsToCsv, type ExportContact } from "./contact-export";

function parseCsv(csv: string): string[][] {
  const text = csv.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\n$/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

const SAMPLE: ExportContact = {
  id: "c1",
  full_name: "Ada Lovelace",
  email: "ada@example.com",
  personal_email: "ada.home@example.com",
  all_emails: ["ada@example.com", "ada.work@example.com"],
  phone: "(317) 555-0100",
  phones: [{ number: "317-555-0199", label: "mobile" }],
  all_phones: ["3175550100", "317-555-0142"],
  work_phone: "317-555-0142",
  home_address: {
    streetAddress: "1 Analytical Way",
    city: "London",
    region: "IN",
    postalCode: "46204",
    country: "US",
  },
  work_address: "10 Office Rd",
  company: "Analytical Engines",
  job_title: "Programmer",
  notes: 'Says "hello",\nand keeps notes',
  tags: [{ tag: "plays_sport", value: "chess" }, "vip"],
  birthday: "12-10",
  google_resource_name: "people/c123",
  google_contact_id: "people/c123",
  created_at: "2026-01-01T00:00:00.000Z",
  tom_ai_updated_at: "2026-06-01T00:00:00.000Z",
  last_synced_at: "2026-12-01T00:00:00.000Z",
};

describe("contact CSV export", () => {
  it("puts every phone, email, address part, tag, and timestamp in its own column", () => {
    const [header, row] = parseCsv(contactsToCsv([SAMPLE]));
    const record = Object.fromEntries(header.map((name, index) => [name, row[index]]));

    assert.equal(record.full_name, "Ada Lovelace");
    assert.equal(record.email_1, "ada@example.com");
    assert.equal(record.email_1_label, "primary");
    assert.equal(record.email_2, "ada.home@example.com");
    assert.equal(record.email_2_label, "personal");
    assert.equal(record.email_3, "ada.work@example.com");
    assert.equal(record.phone_1, "(317) 555-0100");
    assert.equal(record.phone_2, "317-555-0199");
    assert.equal(record.phone_2_label, "mobile");
    assert.equal(record.phone_3, "317-555-0142");
    assert.equal(record.phone_3_label, "work");
    assert.equal(record.home_street, "1 Analytical Way");
    assert.equal(record.home_city, "London");
    assert.equal(record.home_region, "IN");
    assert.equal(record.home_postal_code, "46204");
    assert.equal(record.work_street, "10 Office Rd");
    assert.equal(record.company, "Analytical Engines");
    assert.equal(record.job_title, "Programmer");
    assert.equal(record.notes, 'Says "hello",\nand keeps notes');
    assert.equal(record.tag_1, "plays_sport: chess");
    assert.equal(record.tag_2, "vip");
    assert.equal(record.birthday, "12-10");
    assert.equal(record.google_resource_name, "people/c123");
    assert.equal(record.created_at, "2026-01-01T00:00:00.000Z");
    assert.equal(record.tom_ai_updated_at, "2026-06-01T00:00:00.000Z");
    assert.equal(record.last_synced_at, "2026-12-01T00:00:00.000Z");
    assert.equal(header.length, row.length);
  });

  it("keeps a short contact aligned when another contact has more values", () => {
    const [header, first, second] = parseCsv(contactsToCsv([
      { full_name: "Only Name" },
      SAMPLE,
    ]));
    assert.equal(first.length, header.length);
    assert.equal(second.length, header.length);
    assert.equal(first[header.indexOf("email_3")], "");
    assert.equal(second[header.indexOf("email_3")], "ada.work@example.com");
  });

  it("does not let a note that starts with = become a spreadsheet formula", () => {
    const [, row] = parseCsv(contactsToCsv([{ notes: "=1+1", full_name: "Pat" }]));
    const header = parseCsv(contactsToCsv([{ notes: "=1+1" }]))[0];
    assert.equal(row[header.indexOf("notes")], "'=1+1");
  });

  it("writes one row per contact for a few thousand people", () => {
    const contacts = Array.from({ length: 4000 }, (_, index) => ({
      id: `id-${index}`,
      full_name: `Person ${index}`,
      email: `p${index}@example.com`,
      phone: `317555${String(index).padStart(4, "0")}`,
    }));
    const rows = parseCsv(contactsToCsv(contacts));
    assert.equal(rows.length, 4001);
    assert.equal(rows[4000][1], "Person 3999");
  });
});
