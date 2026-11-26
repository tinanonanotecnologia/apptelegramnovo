import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { reviews, telegramLinks } from "@/db/schema";
import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { isOneOf, parseBoundedInteger } from "@/app/api/_lib/validation";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 20;
const STATUSES = ["pending", "approved", "rejected"] as const;
const headers = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  if (!(await isAdminAuthenticated())) {
    return NextResponse.json({ success: false, error: "Autenticação necessária." }, { status: 401, headers });
  }

  try {
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") || "pending";
    const query = (searchParams.get("q") || "").trim();
    const page = parseBoundedInteger(searchParams.get("page"), { min: 1, max: 100_000, fallback: 1 });

    if ((status !== "all" && !isOneOf(status, STATUSES)) || page === null || query.length > 200) {
      return NextResponse.json({ success: false, error: "Filtro de comentários inválido." }, { status: 400, headers });
    }

    // Escape LIKE wildcards so a search for '%' or '_' searches the literal text.
    const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    const searchFilter = query
      ? or(ilike(reviews.comment, pattern), ilike(reviews.authorName, pattern), ilike(telegramLinks.title, pattern))
      : undefined;

    const [totals] = await db
      .select({
        pending: sql<string>`count(*) filter (where ${reviews.status} = 'pending')`,
        approved: sql<string>`count(*) filter (where ${reviews.status} = 'approved')`,
        rejected: sql<string>`count(*) filter (where ${reviews.status} = 'rejected')`,
      })
      .from(reviews)
      .innerJoin(telegramLinks, eq(telegramLinks.id, reviews.linkId))
      .where(searchFilter);

    const counts = {
      pending: Number(totals.pending),
      approved: Number(totals.approved),
      rejected: Number(totals.rejected),
    };
    const total = status === "all" ? counts.pending + counts.approved + counts.rejected : counts[status as keyof typeof counts];

    const rows = await db
      .select({
        id: reviews.id,
        linkId: reviews.linkId,
        linkTitle: telegramLinks.title,
        authorName: reviews.authorName,
        rating: reviews.rating,
        comment: reviews.comment,
        status: reviews.status,
        createdAt: reviews.createdAt,
      })
      .from(reviews)
      .innerJoin(telegramLinks, eq(telegramLinks.id, reviews.linkId))
      .where(and(searchFilter, status === "all" ? undefined : eq(reviews.status, status as (typeof STATUSES)[number])))
      .orderBy(desc(reviews.createdAt), desc(reviews.id))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE);

    return NextResponse.json({ success: true, data: { reviews: rows, total, page, pageSize: PAGE_SIZE, counts } }, { headers });
  } catch (error) {
    console.error("Error fetching reviews for moderation:", error);
    return NextResponse.json({ success: false, error: "Não foi possível carregar os comentários." }, { status: 500, headers });
  }
}
