/**
 * The account owner's own phone, email, and signature, and the company
 * switchboard, must never be saved onto someone else or pushed to that
 * person's Google contact.
 *
 * Tom's mobile 317-731-3585 and Thumbprint's main line 317-703-3449 were
 * stored on other people. Signature lines such as "CEO / Thomas Rector" and
 * "Molly Richardson | Assistant General Manager" were stored as those
 * people's company or title.
 */

export const COMPANY_EMAIL_DOMAIN = "thumbprint.com";

const SWITCHBOARD_LABEL = /\b(office|main|switchboard|reception|front\s*desk|headquarters|\bhq\b)\b/i;

export interface PhoneSample {
  number?: string | null;
  label?: string | null;
  type?: string | null;
}

export interface IdentityContact {
  id?: string | null;
  full_name?: string | null;
  email?: string | null;
  all_emails?: string[] | null;
  is_self?: boolean | null;
  phone?: string | null;
  phones?: (PhoneSample | string)[] | null;
  all_phones?: string[] | null;
  work_phone?: string | null;
  job_title?: string | null;
}

export interface AccountIdentity {
  ownerNames: string[];
  staffNames: string[];
  ownerEmails: string[];
  /** Every number on the account owner's own card, including their mobile. */
  ownerPhones: string[];
  /** Company main / switchboard numbers. */
  switchboardPhones: string[];
}

export interface SubjectRef {
  name?: string | null;
  emails?: (string | null | undefined)[] | null;
  isSelf?: boolean | null;
}

export interface AssignedFields {
  email?: string | null;
  all_emails?: string[] | null;
  phone?: string | null;
  phones?: { number?: string | null; label?: string | null; type?: string | null; googleType?: string | null }[] | null;
  all_phones?: string[] | null;
  company?: string | null;
  job_title?: string | null;
}

export function phoneDigits(value: string | null | undefined): string {
  if (!value) return "";
  const digits = value.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  return digits;
}

function cleanEmail(value: string | null | undefined): string {
  return (value || "").trim().toLowerCase();
}

function nameTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1);
}

function samePerson(a?: string | null, b?: string | null): boolean {
  const left = nameTokens(a || "");
  const right = nameTokens(b || "");
  if (left.length < 2 || right.length < 2) return false;
  return left[0] === right[0] && left[left.length - 1] === right[right.length - 1];
}

function emailsOf(contact: IdentityContact): string[] {
  return [contact.email, ...(contact.all_emails || [])].map(cleanEmail).filter(Boolean);
}

function isInternal(contact: IdentityContact): boolean {
  return emailsOf(contact).some((email) => email.endsWith(`@${COMPANY_EMAIL_DOMAIN}`));
}

interface CollectedPhone {
  digits: string;
  label: string;
}

function collectPhones(contact: IdentityContact): CollectedPhone[] {
  const found: CollectedPhone[] = [];
  const seen = new Set<string>();
  const add = (value: string | null | undefined, label: string) => {
    const digits = phoneDigits(value);
    if (digits.length < 10 || seen.has(digits)) return;
    seen.add(digits);
    found.push({ digits, label });
  };
  add(contact.phone, "primary");
  for (const phone of contact.phones || []) {
    if (typeof phone === "string") add(phone, "");
    else add(phone?.number, `${phone?.label || ""} ${phone?.type || ""}`);
  }
  for (const phone of contact.all_phones || []) add(phone, "");
  add(contact.work_phone, "work");
  return found;
}

function isSwitchboardLabel(label: string): boolean {
  return SWITCHBOARD_LABEL.test(label);
}

export function buildAccountIdentity(args: {
  ownerName?: string | null;
  ownerEmail?: string | null;
  contacts: IdentityContact[];
}): AccountIdentity {
  const ownerEmail = cleanEmail(args.ownerEmail);
  const ownerContacts = args.contacts.filter((contact) => {
    if (contact.is_self) return true;
    if (ownerEmail && emailsOf(contact).includes(ownerEmail)) return true;
    if (args.ownerName && samePerson(contact.full_name, args.ownerName)) return true;
    return false;
  });
  const internal = args.contacts.filter((contact) => isInternal(contact) || ownerContacts.includes(contact));

  const ownerPhones = new Set<string>();
  const switchboard = new Set<string>();
  const phoneHolders = new Map<string, number>();

  for (const contact of ownerContacts) {
    for (const phone of collectPhones(contact)) ownerPhones.add(phone.digits);
  }
  for (const contact of internal) {
    for (const phone of collectPhones(contact)) {
      phoneHolders.set(phone.digits, (phoneHolders.get(phone.digits) || 0) + 1);
      if (isSwitchboardLabel(phone.label)) switchboard.add(phone.digits);
    }
  }
  for (const [digits, count] of phoneHolders) {
    if (count >= 2) switchboard.add(digits);
  }

  const ownerEmails = new Set<string>();
  if (ownerEmail) ownerEmails.add(ownerEmail);
  for (const contact of ownerContacts) emailsOf(contact).forEach((email) => ownerEmails.add(email));

  const ownerNames = [args.ownerName, ...ownerContacts.map((contact) => contact.full_name)]
    .map((name) => (name || "").trim())
    .filter(Boolean);
  const staffNames = [...ownerNames, ...internal.map((contact) => (contact.full_name || "").trim())].filter(Boolean);

  return {
    ownerNames: [...new Set(ownerNames)],
    staffNames: [...new Set(staffNames)],
    ownerEmails: [...ownerEmails],
    ownerPhones: [...ownerPhones],
    switchboardPhones: [...switchboard],
  };
}

function subjectIsOwner(identity: AccountIdentity, subject: SubjectRef): boolean {
  if (subject.isSelf) return true;
  const emails = (subject.emails || []).map(cleanEmail).filter(Boolean);
  if (emails.some((email) => identity.ownerEmails.includes(email))) return true;
  return identity.ownerNames.some((name) => samePerson(name, subject.name));
}

function valueNamesPerson(value: string, personName: string): boolean {
  const tokens = nameTokens(personName);
  if (tokens.length < 2) return false;
  const haystack = ` ${value.toLowerCase().replace(/[^a-z]+/g, " ")} `;
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  return haystack.includes(` ${first} `) && haystack.includes(` ${last} `);
}

export function foreignPhoneReason(
  identity: AccountIdentity,
  number: string | null | undefined,
  subject: SubjectRef
): "owner_phone" | "company_switchboard" | null {
  if (subjectIsOwner(identity, subject)) return null;
  const digits = phoneDigits(number);
  if (digits.length < 10) return null;
  if (identity.switchboardPhones.includes(digits)) return "company_switchboard";
  if (identity.ownerPhones.includes(digits)) return "owner_phone";
  return null;
}

export function foreignEmailBlocked(
  identity: AccountIdentity,
  email: string | null | undefined,
  subject: SubjectRef
): boolean {
  if (!email || subjectIsOwner(identity, subject)) return false;
  return identity.ownerEmails.includes(cleanEmail(email));
}

/** A signature line that names the owner or a coworker is not this person's title or company. */
export function foreignSignatureTextBlocked(
  identity: AccountIdentity,
  value: string | null | undefined,
  subject: SubjectRef
): boolean {
  const text = (value || "").trim();
  if (!text || subjectIsOwner(identity, subject)) return false;
  return identity.staffNames.some((name) => valueNamesPerson(text, name) && !samePerson(name, subject.name));
}

export async function loadAccountIdentity(supabase: any, userId: string): Promise<AccountIdentity> {
  const [{ data: user }, { data: contacts }] = await Promise.all([
    supabase.from("tom_users").select("name, email").eq("id", userId).maybeSingle(),
    supabase
      .from("tom_contacts")
      .select("id, full_name, email, all_emails, is_self, phone, phones, all_phones, work_phone, job_title")
      .eq("user_id", userId),
  ]);
  return buildAccountIdentity({
    ownerName: user?.name,
    ownerEmail: user?.email,
    contacts: contacts || [],
  });
}

export function subjectOf(contact: {
  full_name?: string | null;
  email?: string | null;
  all_emails?: string[] | null;
  is_self?: boolean | null;
}): SubjectRef {
  return {
    name: contact.full_name,
    emails: [contact.email, ...(contact.all_emails || [])],
    isSelf: !!contact.is_self,
  };
}

export function scrubForeignAssignment<T extends AssignedFields>(
  fields: T,
  identity: AccountIdentity,
  subject: SubjectRef
): T {
  const next: T = { ...fields };
  if (foreignEmailBlocked(identity, next.email, subject)) delete next.email;
  if (next.all_emails) {
    next.all_emails = next.all_emails.filter((email) => !foreignEmailBlocked(identity, email, subject));
  }
  if (foreignPhoneReason(identity, next.phone, subject)) delete next.phone;
  if (next.phones) {
    next.phones = next.phones.filter((phone) => !foreignPhoneReason(identity, phone?.number, subject));
  }
  if (next.all_phones) {
    next.all_phones = next.all_phones.filter((phone) => !foreignPhoneReason(identity, phone, subject));
  }
  if (foreignSignatureTextBlocked(identity, next.company, subject)) delete next.company;
  if (foreignSignatureTextBlocked(identity, next.job_title, subject)) delete next.job_title;
  return next;
}
