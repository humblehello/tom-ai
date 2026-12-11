/**
 * Read-only CSV of one user's contacts, for comparing Humble Hello with Google.
 * Multi-value fields become email_1, email_2, phone_1, phone_2, and so on.
 */

export interface ExportContact {
  id?: string | null;
  full_name?: string | null;
  email?: string | null;
  all_emails?: string[] | null;
  personal_email?: string | null;
  work_email?: string | null;
  phone?: string | null;
  phones?: ({ number?: string | null; label?: string | null; type?: string | null } | string)[] | null;
  all_phones?: string[] | null;
  work_phone?: string | null;
  home_address?: unknown;
  work_address?: unknown;
  company?: string | null;
  job_title?: string | null;
  notes?: string | null;
  tags?: unknown;
  birthday?: string | null;
  google_resource_name?: string | null;
  google_contact_id?: string | null;
  created_at?: string | null;
  tom_ai_updated_at?: string | null;
  last_synced_at?: string | null;
}

export const CONTACT_EXPORT_COLUMNS = [
  "id",
  "full_name",
  "email",
  "all_emails",
  "personal_email",
  "work_email",
  "phone",
  "phones",
  "all_phones",
  "work_phone",
  "home_address",
  "work_address",
  "company",
  "job_title",
  "notes",
  "tags",
  "birthday",
  "google_resource_name",
  "google_contact_id",
  "created_at",
  "tom_ai_updated_at",
  "last_synced_at",
].join(", ");

/** Supabase returns at most 1000 rows unless the query pages. */
export const EXPORT_PAGE_SIZE = 1000;

const ADDRESS_FIELDS = ["street", "city", "region", "postal_code", "country"] as const;

interface LabeledValue {
  value: string;
  label: string;
}

interface AddressParts {
  street: string;
  city: string;
  region: string;
  postal_code: string;
  country: string;
}

const EMPTY_ADDRESS: AddressParts = { street: "", city: "", region: "", postal_code: "", country: "" };

function text(value: unknown): string {
  if (value == null) return "";
  return String(value).trim();
}

function digits(value: string): string {
  return value.replace(/\D/g, "");
}

function addUnique(list: LabeledValue[], value: unknown, label: string) {
  const cleaned = text(value);
  if (!cleaned) return;
  const key = cleaned.toLowerCase();
  if (list.some((item) => item.value.toLowerCase() === key)) return;
  list.push({ value: cleaned, label });
}

export function collectEmails(contact: ExportContact): LabeledValue[] {
  const emails: LabeledValue[] = [];
  addUnique(emails, contact.email, "primary");
  addUnique(emails, contact.personal_email, "personal");
  addUnique(emails, contact.work_email, "work");
  for (const email of contact.all_emails || []) addUnique(emails, email, "other");
  return emails;
}

export function collectPhones(contact: ExportContact): LabeledValue[] {
  const phones: LabeledValue[] = [];
  const seen = new Set<string>();
  const add = (value: unknown, label: string) => {
    const cleaned = text(value);
    if (!cleaned) return;
    const key = digits(cleaned) || cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    phones.push({ value: cleaned, label });
  };

  add(contact.phone, "primary");
  for (const phone of contact.phones || []) {
    if (typeof phone === "string") add(phone, "");
    else add(phone?.number, text(phone?.label) || text(phone?.type));
  }
  add(contact.work_phone, "work");
  for (const phone of contact.all_phones || []) add(phone, "");
  return phones;
}

export function addressParts(value: unknown): AddressParts {
  if (!value) return { ...EMPTY_ADDRESS };
  if (typeof value === "string") return { ...EMPTY_ADDRESS, street: value.trim() };
  if (typeof value !== "object" || Array.isArray(value)) return { ...EMPTY_ADDRESS };
  const address = value as Record<string, unknown>;
  return {
    street: text(address.streetAddress || address.street || address.formatted),
    city: text(address.city),
    region: text(address.region || address.state),
    postal_code: text(address.postalCode || address.zip),
    country: text(address.country),
  };
}

export function collectTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const tags: string[] = [];
  for (const tag of value) {
    if (typeof tag === "string") {
      if (tag.trim()) tags.push(tag.trim());
      continue;
    }
    if (!tag || typeof tag !== "object") continue;
    const record = tag as Record<string, unknown>;
    const name = text(record.tag || record.name);
    const detail = text(record.value);
    const rendered = [name, detail].filter(Boolean).join(": ");
    if (rendered) tags.push(rendered);
  }
  return tags;
}

function csvCell(value: string): string {
  let cell = value ?? "";
  // A leading = + - or @ is a formula in Excel. Keep the text, don't run it.
  if (/^[=+\-@]/.test(cell)) cell = `'${cell}`;
  if (/[",\n\r]/.test(cell)) return `"${cell.replace(/"/g, '""')}"`;
  return cell;
}

function numberedHeaders(prefix: string, count: number, withLabel: boolean): string[] {
  const headers: string[] = [];
  for (let i = 1; i <= count; i++) {
    headers.push(`${prefix}_${i}`);
    if (withLabel) headers.push(`${prefix}_${i}_label`);
  }
  return headers;
}

export function contactsToCsv(contacts: ExportContact[]): string {
  const emails = contacts.map(collectEmails);
  const phones = contacts.map(collectPhones);
  const tags = contacts.map((contact) => collectTags(contact.tags));
  const emailCount = Math.max(1, ...emails.map((list) => list.length));
  const phoneCount = Math.max(1, ...phones.map((list) => list.length));
  const tagCount = Math.max(1, ...tags.map((list) => list.length));

  const headers = [
    "id",
    "full_name",
    ...numberedHeaders("email", emailCount, true),
    ...numberedHeaders("phone", phoneCount, true),
    ...ADDRESS_FIELDS.map((field) => `home_${field}`),
    ...ADDRESS_FIELDS.map((field) => `work_${field}`),
    "company",
    "job_title",
    "notes",
    ...numberedHeaders("tag", tagCount, false),
    "birthday",
    "google_resource_name",
    "google_contact_id",
    "created_at",
    "tom_ai_updated_at",
    "last_synced_at",
  ];

  const lines = [headers.map(csvCell).join(",")];
  contacts.forEach((contact, index) => {
    const home = addressParts(contact.home_address);
    const work = addressParts(contact.work_address);
    const cells = [
      text(contact.id),
      text(contact.full_name),
      ...expandLabeled(emails[index], emailCount),
      ...expandLabeled(phones[index], phoneCount),
      ...ADDRESS_FIELDS.map((field) => home[field]),
      ...ADDRESS_FIELDS.map((field) => work[field]),
      text(contact.company),
      text(contact.job_title),
      text(contact.notes),
      ...expandPlain(tags[index], tagCount),
      text(contact.birthday),
      text(contact.google_resource_name),
      text(contact.google_contact_id),
      text(contact.created_at),
      text(contact.tom_ai_updated_at),
      text(contact.last_synced_at),
    ];
    lines.push(cells.map(csvCell).join(","));
  });

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function expandLabeled(values: LabeledValue[], count: number): string[] {
  const cells: string[] = [];
  for (let i = 0; i < count; i++) {
    cells.push(values[i]?.value || "", values[i]?.label || "");
  }
  return cells;
}

function expandPlain(values: string[], count: number): string[] {
  const cells: string[] = [];
  for (let i = 0; i < count; i++) cells.push(values[i] || "");
  return cells;
}
