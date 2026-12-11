import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  CONTACT_EXPORT_COLUMNS,
  contactsToCsv,
  EXPORT_PAGE_SIZE,
  type ExportContact,
} from "../../../lib/contact-export";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function getSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

async function getUserId(): Promise<string | null> {
  const cookieStore = await cookies();
  const session = cookieStore.get("tom_session")?.value;
  if (!session) return null;
  const { data } = await getSupabase().from("tom_users").select("id").eq("id", session).single();
  return data?.id || null;
}

export async function GET() {
  const userId = await getUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const supabase = getSupabase();
  const contacts: ExportContact[] = [];

  for (let from = 0; ; from += EXPORT_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("tom_contacts")
      .select(CONTACT_EXPORT_COLUMNS)
      .eq("user_id", userId)
      .order("full_name", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + EXPORT_PAGE_SIZE - 1);

    if (error) {
      console.error("Contact export read failed:", error.message);
      return NextResponse.json({ error: "Could not read contacts" }, { status: 500 });
    }

    const page = (data || []) as ExportContact[];
    contacts.push(...page);
    if (page.length < EXPORT_PAGE_SIZE) break;
  }

  const csv = contactsToCsv(contacts);
  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="humble-hello-contacts-${day}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
