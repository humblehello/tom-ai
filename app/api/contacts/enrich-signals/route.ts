import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { getValidAccessToken } from "../../../lib/google";
import { createGoogleContact, updateGoogleContact } from "../../../lib/googleContacts";
import { contactImportGuard } from "../../../lib/contactGuard";
import { fillBlankFields } from "../../../lib/contactFieldPolicy";
import { insertContact, selectContacts, updateContact } from "../../../lib/contactWrite";
import { findContactsByEmail, insertDecision } from "../../../lib/contact-dedupe";
import { isAutoReplyTemplate } from "../../../lib/auto-reply-templates";
import { junkInboundReason, screenInboundSender, type SentMessage } from "../../../lib/inbound-screen";
import { loadAccountIdentity, subjectOf } from "../../../lib/owner-block";
import {
  collectPhoneOwners,
  extractBodiesFromPayload,
  headerValue,
  internalEmployeesFromContacts,
  mergeSignatureParses,
  parseAddress,
  parseSenderSignature,
  signatureFieldUpdates,
  type InternalEmployee,
  type OtherPhoneOwner,
  type PhoneConflict,
  type SignatureParseResult,
} from "../../../lib/signature-parser";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

async function getUserId(req: NextRequest): Promise<string | null> {
  const cookieStore = await cookies();
  const cookie = cookieStore.get("tom_session")?.value;
  if (cookie) return cookie;
  const body = await req.json().catch(() => ({}));
  return body.user_id || null;
}

function decodeBase64(data: string): string {
  try { return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf-8"); }
  catch { return ""; }
}

function extractTextFromPayload(payload: any): string {
  if (!payload) return "";
  if (payload.mimeType === "text/plain" && payload.body?.data) return decodeBase64(payload.body.data);
  if (payload.parts) { for (const part of payload.parts) { const t = extractTextFromPayload(part); if (t) return t; } }
  return "";
}

async function loadSignatureContext(userId: string): Promise<{ employees: InternalEmployee[]; owners: OtherPhoneOwner[] }> {
  const { data, error } = await supabase
    .from("tom_contacts")
    .select("id, full_name, email, all_emails, phone, phones, all_phones")
    .eq("user_id", userId);
  if (error || !data) {
    console.error("Signature context load failed:", error?.message);
    return { employees: [], owners: [] };
  }
  return {
    employees: internalEmployeesFromContacts(data),
    owners: collectPhoneOwners(data),
  };
}

async function recordPhoneConflicts(
  userId: string,
  contact: { id: string; full_name?: string | null; email?: string | null; phone?: string | null },
  conflicts: PhoneConflict[]
) {
  for (const conflict of conflicts) {
    const { error } = await supabase.from("tom_contact_updates").insert({
      user_id: userId,
      contact_id: contact.id,
      contact_name: contact.full_name || null,
      field_updated: "phone_conflict",
      old_value: contact.phone || null,
      new_value: `${conflict.number} [${conflict.kind}] ${conflict.detail}`.slice(0, 500),
      source: "signature_parse",
      email_subject: null,
      email_from: contact.email || null,
    });
    if (error) console.error("phone_conflict log failed:", error.message);
  }
}

// ── Process signatures for N contacts ────────────────────────────────────────
async function processSignatures(userId: string, batchSize: number) {
  const accessToken = await getValidAccessToken(userId);
  const context = await loadSignatureContext(userId);
  const identity = await loadAccountIdentity(supabase, userId);

  // Pick contacts with emails, not yet signature-scanned, prioritize by email count
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: contacts } = await selectContacts(
    supabase,
    "id, full_name, email, phone, phones, job_title, company, linkedin_url, twitter_url, google_resource_name",
    (query) =>
      query
        .eq("user_id", userId)
        .not("email", "is", null)
        .or(`signature_scanned_at.is.null,signature_scanned_at.lt.${sevenDaysAgo}`)
        .order("email_count", { ascending: false })
        .limit(batchSize)
  );

  let updated = 0;
  for (const contact of contacts || []) {
    try {
      // Only mail this person sent. Sent-mail signatures belong to the account owner.
      const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
      url.searchParams.set("q", `from:${contact.email} -category:promotions`);
      url.searchParams.set("maxResults", "3");
      const listRes = await fetch(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });
      const listData = await listRes.json();

      if (!listData.messages?.length) {
        await supabase.from("tom_contacts").update({ signature_scanned_at: new Date().toISOString() }).eq("id", contact.id).eq("user_id", userId);
        continue;
      }

      const parses: SignatureParseResult[] = [];
      for (const msg of listData.messages.slice(0, 3)) {
        const msgRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=full`, { headers: { Authorization: `Bearer ${accessToken}` } });
        const msgData = await msgRes.json();
        const headers = msgData.payload?.headers || [];
        const from = parseAddress(headerValue(headers, "from"));
        const bodies = extractBodiesFromPayload(msgData.payload);
        parses.push(parseSenderSignature({
          bodyText: bodies.text,
          bodyHtml: bodies.html,
          senderName: contact.full_name,
          senderAliases: [from.name],
          senderEmail: contact.email,
          headers,
          folder: "inbox",
          internalEmployees: context.employees,
          phonesOnOtherContacts: context.owners.filter((owner) => owner.contactId !== contact.id),
          accountIdentity: identity,
        }));
        await new Promise(r => setTimeout(r, 50));
      }

      const merged = mergeSignatureParses(parses);
      const decision = signatureFieldUpdates(merged, contact);
      const filled = fillBlankFields(
        contact,
        decision.updates,
        ["phone", "phones", "all_phones", "linkedin_url", "twitter_url", "job_title", "company"],
        "scrape"
      );
      const updatePayload: any = { signature_scanned_at: new Date().toISOString(), ...filled };

      await updateContact(supabase, contact.id, userId, updatePayload);
      if (Object.keys(filled).some((key) => key !== "field_provenance")) updated++;
      await recordPhoneConflicts(userId, contact, decision.conflicts);

      // Only write a number to Google when the fill-blank rules kept it.
      const googlePhones = (filled.phone || filled.phones) ? decision.googlePhones : [];
      if (googlePhones.length && contact.google_resource_name) {
        try {
          await updateGoogleContact(accessToken, contact.google_resource_name, {
            phones: googlePhones.map((phone) => ({ number: phone.number, googleType: phone.googleType })),
            guard: { identity, subject: subjectOf(contact) },
          });
        } catch (e) {
          console.error(`Google phone append failed for ${contact.id}:`, e);
        }
      }

      await new Promise(r => setTimeout(r, 200));
    } catch (e) {
      console.error(`Signature scan error for ${contact.id}:`, e);
    }
  }

  return { scanned: contacts?.length || 0, updated };
}
const JUNK_DOMAIN_PREFIXES = ["mail.","email.","send.","msg.","ifly.","em.","t.","notify.","notification.","engagement.","welcome.","e-exclusive.","card.","business.","reply."];
const JUNK_SENDING_DOMAINS = ["substack.com","mailchimp.com","sendgrid.net","constantcontact.com","amazonses.com","shadow.outlook.com","mindbodyonline.com","pacers-mail.com","fyxer.com"];

async function stageInboundPending(userId: string, email: string, fullName: string, subject: string, reason: string) {
  const { error } = await supabase.from("inbound_pending_contacts").upsert({
    user_id: userId,
    email,
    full_name: fullName,
    subject: subject || null,
    reason,
    source: "inbox_scan",
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id,email" });
  if (error) {
    console.error(`Inbound sender ${email} was not saved (${reason}). Contact was not created.`, error.message);
  }
}

async function sentMessagesTo(accessToken: string, email: string): Promise<SentMessage[]> {
  const query = `in:sent to:${email} newer_than:2y`;
  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=5&q=${encodeURIComponent(query)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const listData = await listRes.json();
  const out: SentMessage[] = [];
  for (const msg of (listData.messages || []).slice(0, 3)) {
    const metaRes = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=Date`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const meta = await metaRes.json();
    const date = (meta.payload?.headers || []).find((h: any) => h.name === "Date")?.value || null;
    let body = meta.snippet || "";
    if (body && !isAutoReplyTemplate(body)) {
      const fullRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=full`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      const full = await fullRes.json();
      const bodies = extractBodiesFromPayload(full.payload);
      body = (bodies.text || bodies.html || body).slice(0, 4000);
    }
    out.push({ body, date });
  }
  return out;
}

async function createContactsFromInbox(userId: string, accessToken: string) {
  const { data: userData } = await supabase
    .from("tom_users")
    .select("email")
    .eq("id", userId)
    .single();
  const ownEmail = userData?.email?.toLowerCase() || "";

  // Recent inbox mail. Machine senders are filtered in code, not only by the query,
  // so a human-looking cold pitch still has to pass the two-way check.
  const thirtyDaysAgo = Math.floor((Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000);
  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=40&q=after:${thirtyDaysAgo} -from:me`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const listData = await listRes.json();
  if (!listData.messages?.length) return { created: 0, pending: 0, skipped: 0 };

  const context = await loadSignatureContext(userId);
  const identity = await loadAccountIdentity(supabase, userId);
  let created = 0;
  let pending = 0;
  let skipped = 0;
  let sentChecks = 0;
  const seen = new Set<string>();

  for (const msg of listData.messages.slice(0, 40)) {
    try {
      const msgRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post&metadataHeaders=Precedence`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      const msgData = await msgRes.json();
      const headers = msgData.payload?.headers || [];
      const fromHeader = headerValue(headers, "From");
      const emailMatch = fromHeader.match(/<(.+?)>/) || fromHeader.match(/([^\s]+@[^\s]+)/);
      if (!emailMatch) continue;
      const email = emailMatch[1].toLowerCase().trim();
      if (!email || email === ownEmail || email.includes(ownEmail) || seen.has(email)) continue;
      seen.add(email);

      const domain = email.split("@")[1] || "";
      if (JUNK_SENDING_DOMAINS.some(j => domain === j) || JUNK_DOMAIN_PREFIXES.some(j => domain.startsWith(j))) {
        skipped++;
        continue;
      }
      if (junkInboundReason(email, headers)) {
        skipped++;
        continue;
      }

      const nameMatch = fromHeader.match(/^"?([^"<]+)"?\s*</);
      const fullName = nameMatch ? nameMatch[1].trim() : email.split("@")[0];
      const subject = headerValue(headers, "Subject");
      const inboundDate = headerValue(headers, "Date");

      // One email, one person. A failed or ambiguous lookup must not create another.
      const existing = await findContactsByEmail(supabase, userId, email);
      if (insertDecision(existing) === "skip") continue;

      const guard = await contactImportGuard(userId, email, fullName, "inbox_scan", { from: fromHeader });
      if (guard !== "allow") continue;

      // Cap Gmail sent lookups so this job stays inside its time limit.
      // Unchecked senders are staged, not saved.
      let sentMessages: SentMessage[] = [];
      if (sentChecks >= 12) {
        await stageInboundPending(userId, email, fullName, subject, "sent_mail_unverified");
        pending++;
        continue;
      }
      sentChecks++;
      sentMessages = await sentMessagesTo(accessToken, email);

      const decision = screenInboundSender({ email, headers, sentMessages, inboundDate });
      if (decision.action !== "create") {
        await stageInboundPending(userId, email, fullName, subject, decision.reason);
        pending++;
        continue;
      }

      const fullMsgRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=full`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      const fullMsg = await fullMsgRes.json();
      const fullHeaders = fullMsg.payload?.headers || [];
      const bodies = extractBodiesFromPayload(fullMsg.payload);
      const sigData = signatureFieldUpdates(parseSenderSignature({
        bodyText: bodies.text,
        bodyHtml: bodies.html,
        senderName: fullName,
        senderEmail: email,
        headers: fullHeaders,
        folder: "inbox",
        internalEmployees: context.employees,
        phonesOnOtherContacts: context.owners,
        accountIdentity: identity,
      }), {});

      const scrapedRow = {
        full_name: fullName,
        email: email,
        phone: sigData.updates.phone || null,
        phones: sigData.updates.phones || null,
        all_phones: sigData.updates.all_phones || null,
        job_title: sigData.updates.job_title || null,
        company: sigData.updates.company || null,
        linkedin_url: sigData.updates.linkedin_url || null,
      };
      const { data: newContact } = await insertContact(
        supabase,
        {
          user_id: userId,
          ...scrapedRow,
          signature_scanned_at: new Date().toISOString(),
          last_synced_at: new Date().toISOString(),
          field_provenance: fillBlankFields(
            null,
            scrapedRow,
            ["full_name", "email", "phone", "job_title", "company", "linkedin_url"],
            "scrape"
          ).field_provenance,
        },
        { returning: true }
      );

      if (newContact) {
        await recordPhoneConflicts(userId, newContact, sigData.conflicts);
        try {
          const resourceName = await createGoogleContact(accessToken, {
            full_name: newContact.full_name,
            email: newContact.email,
            phone: newContact.phone,
            phones: sigData.googlePhones,
            company: newContact.company,
            job_title: newContact.job_title,
            guard: { identity, subject: subjectOf(newContact) },
          });
          if (resourceName) {
            await supabase
              .from("tom_contacts")
              .update({ google_resource_name: resourceName })
              .eq("id", newContact.id);
          }
        } catch {}
        await supabase.from("inbound_pending_contacts").delete().eq("user_id", userId).eq("email", email);
        created++;
      }
    } catch (e) {
      console.error("Inbox scan error:", e);
    }
  }

  return { created, pending, skipped };
}
// ── Process Google Calendar for shared events ─────────────────────────────────
async function processCalendar(userId: string, batchSize: number) {
  const accessToken = await getValidAccessToken(userId);

  // Fetch calendar events from last 2 years
  const twoYearsAgo = new Date(Date.now() - 2 * 365 * 24 * 60 * 60 * 1000).toISOString();
  const now = new Date().toISOString();

  const calUrl = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
  calUrl.searchParams.set("timeMin", twoYearsAgo);
  calUrl.searchParams.set("timeMax", now);
  calUrl.searchParams.set("maxResults", "500");
  calUrl.searchParams.set("singleEvents", "true");
  calUrl.searchParams.set("orderBy", "startTime");

  const calRes = await fetch(calUrl.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });
  const calData = await calRes.json();

  if (!calData.items?.length) return { events_processed: 0, contacts_updated: 0 };

  // Build map: email -> events they appeared in
  const emailEventMap: Record<string, any[]> = {};

  for (const event of calData.items) {
    if (!event.attendees?.length) continue;
    const attendees = event.attendees.filter((a: any) => !a.self && a.email);

    for (const attendee of attendees) {
      const email = attendee.email.toLowerCase();
      if (!emailEventMap[email]) emailEventMap[email] = [];
      emailEventMap[email].push({
        title: event.summary || "Meeting",
        date: event.start?.dateTime || event.start?.date,
        type: categorizeEvent(event.summary || ""),
        attendee_count: event.attendees.length,
      });
    }
  }

  // Now update contacts with their shared events
  let contactsUpdated = 0;
  const emails = Object.keys(emailEventMap).slice(0, batchSize);

  for (const email of emails) {
    const { data: contact } = await supabase
      .from("tom_contacts")
      .select("id, shared_events, calendar_intimacy_score")
      .eq("user_id", userId)
      .eq("email", email)
      .single();

    if (!contact) continue;

    const events = emailEventMap[email];
    // Sort by date desc, keep last 20
    const sorted = events.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).slice(0, 20);

    // Intimacy score: more meetings = stronger relationship
    const intimacyScore = Math.min(100, events.length * 5 + (events.filter(e => e.attendee_count <= 3).length * 10));

    await supabase
      .from("tom_contacts")
      .update({
        shared_events: sorted,
        calendar_intimacy_score: intimacyScore,
        calendar_scanned_at: new Date().toISOString(),
      })
      .eq("id", contact.id)
      .eq("user_id", userId);

    contactsUpdated++;
  }

  return { events_processed: calData.items.length, contacts_updated: contactsUpdated };
}

function categorizeEvent(title: string): string {
  const t = title.toLowerCase();
  if (t.includes("1:1") || t.includes("1on1") || t.includes("one on one")) return "1on1";
  if (t.includes("lunch") || t.includes("dinner") || t.includes("coffee") || t.includes("drinks")) return "social";
  if (t.includes("interview")) return "interview";
  if (t.includes("review") || t.includes("feedback")) return "review";
  if (t.includes("standup") || t.includes("sync") || t.includes("check-in")) return "team_sync";
  if (t.includes("intro") || t.includes("meet")) return "intro";
  return "meeting";
}

// ── Claude content classifier ─────────────────────────────────────────────────
// Runs on contacts with 5+ emails — detects tone, intimacy, relationship type
async function classifyContactRelationships(userId: string, batchSize: number) {
  const accessToken = await getValidAccessToken(userId);

  // Only run on contacts with 5+ emails, not yet classified or classified >30 days ago
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { data: contacts } = await supabase
    .from("tom_contacts")
    .select("id, full_name, email, email_count, relationship_type, relationship_override, journal_classified, tier_override")
    .eq("user_id", userId)
    .not("email", "is", null)
    .gte("email_count", 5)
    .eq("relationship_override", false)
    .or(`relationship_classified_at.is.null,relationship_classified_at.lt.${thirtyDaysAgo}`)
    .order("email_count", { ascending: false })
    .limit(batchSize);

  if (!contacts?.length) return { classified: 0 };

  let classified = 0;

  for (const contact of contacts) {
    // Skip if journal has already locked this contact
    if (contact.tier_override && contact.journal_classified) continue;

    try {
      // Fetch 10 most recent emails from this contact
      const listRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=from:${contact.email}&maxResults=10`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      const listData = await listRes.json();
      if (!listData.messages?.length) continue;

      const emailTexts: string[] = [];
      for (const msg of listData.messages.slice(0, 10)) {
        const msgRes = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=full`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        const msgData = await msgRes.json();
        const text = extractTextFromPayload(msgData.payload);
        if (text) emailTexts.push(text.slice(0, 500)); // cap per email
        await new Promise(r => setTimeout(r, 100));
      }

      if (!emailTexts.length) continue;

      const emailSample = emailTexts.join("\n---\n").slice(0, 4000);

      // Run Claude classifier
      const classifyRes = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": process.env.ANTHROPIC_API_KEY!,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: "claude-haiku-4-5-20251001",
          max_tokens: 300,
          messages: [{
            role: "user",
            content: `Analyze these emails from ${contact.full_name} and classify the relationship.

EMAILS:
${emailSample}

Return ONLY a JSON object with no markdown:
{
  "relationship_type": "close_friend|friend|family|trusted_colleague|client|colleague|acquaintance|vendor",
  "tone": "very_informal|informal|mixed|formal|very_formal",
  "intimacy_score": 1-10,
  "is_transactional": true|false,
  "confidence": 0-100,
  "signals": ["uses_first_name", "asks_about_family", "shares_personal_news", "only_transactional", "humor", "vulnerability", "project_focused"]
}

RULES:
- very_informal + asks_about_family + personal_news = close_friend or family
- formal + project_focused + no_personal = colleague or vendor
- mixed = trusted_colleague or client
- is_transactional = true if emails are primarily about tasks, projects, or business with no personal warmth
- intimacy_score 1-3 = transactional, 4-6 = professional relationship, 7-10 = personal/close`,
          }],
        }),
      });

      const classifyData = await classifyRes.json();
      const rawText = classifyData.content?.[0]?.text || "{}";
      const clean = rawText.replace(/```json|```/g, "").trim();

      let result: any;
      try { result = JSON.parse(clean); } catch { continue; }

      if (!result.relationship_type) continue;

      // Build update payload
      const update: any = {
        relationship_type: result.relationship_type,
        tone: result.tone,
        intimacy_score: result.intimacy_score,
        relationship_confidence: result.confidence / 100,
        relationship_classified_at: new Date().toISOString(),
      };

      // Queue for approval if confidence < 70
      if (result.confidence < 70) {
        update.needs_relationship_approval = true;
      }

      await supabase
        .from("tom_contacts")
        .update(update)
        .eq("id", contact.id)
        .eq("user_id", userId);

      classified++;
      await new Promise(r => setTimeout(r, 300));

    } catch (e) {
      console.error(`Classifier error for ${contact.id}:`, e);
    }
  }

  return { classified };
}

export async function POST(req: NextRequest) {
  let userId: string | null = null;
  let body: any = {};
  try { body = await req.json(); } catch {}
  userId = body.user_id || null;
  if (!userId) {
    const cookieStore = await cookies();
    userId = cookieStore.get("tom_session")?.value || null;
  }
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const mode = body.mode || "all"; // "signatures" | "calendar" | "classify" | "all"
  const batchSize = body.batch_size || 30;

  const results: any = {};

  if (mode === "signatures" || mode === "all") {
    try {
      const accessToken = await getValidAccessToken(userId);
      const newContacts = await createContactsFromInbox(userId, accessToken);
      results.signatures = await processSignatures(userId, batchSize);
      results.new_from_inbox = newContacts;
    } catch (e: any) {
      results.signatures = { error: e.message };
    }
  }

  if (mode === "calendar" || mode === "all") {
    try {
      results.calendar = await processCalendar(userId, batchSize);
    } catch (e: any) {
      results.calendar = { error: e.message };
    }
  }

  if (mode === "classify" || mode === "all") {
    try {
      results.classify = await classifyContactRelationships(userId, Math.min(batchSize, 10));
    } catch (e: any) {
      results.classify = { error: e.message };
    }
  }

  return NextResponse.json({ success: true, ...results });
}