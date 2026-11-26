import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { reviews, telegramLinks } from "@/db/schema";
import { and, avg, count, eq } from "drizzle-orm";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { isOneOf, parseBoundedInteger } from "@/app/api/_lib/validation";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
const MODERATION_STATUSES = ["approved", "rejected"] as const;

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await isAdminAuthenticated())) {
    return NextResponse.json({ success: false, error: "Autenticação necessária." }, { status: 401, headers });
  }

  try {
    const { id } = await params;
    const reviewId = parseBoundedInteger(id, { min: 1, max: 2_147_483_647 });
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (reviewId === null || !body || typeof body !== "object" || Array.isArray(body) || !isOneOf(body.status, MODERATION_STATUSES)) {
      return NextResponse.json({ success: false, error: "Informe um comentário e uma ação de moderação válidos." }, { status: 400, headers });
    }
    const status = body.status;

    const result = await db.transaction(async (tx) => {
      const [review] = await tx.select({ linkId: reviews.linkId }).from(reviews).where(eq(reviews.id, reviewId));
      if (!review) return null;

      // Lock the shared parent before changing a review. Concurrent moderators
      // of different reviews on the same link then recompute scores in order.
      const [link] = await tx
        .select({ id: telegramLinks.id })
        .from(telegramLinks)
        .where(eq(telegramLinks.id, review.linkId))
        .for("update");
      if (!link) return null;

      const [updatedReview] = await tx.update(reviews).set({ status }).where(eq(reviews.id, reviewId)).returning();
      if (!updatedReview) return null;

      const [scores] = await tx
        .select({ total: count(), average: avg(reviews.rating) })
        .from(reviews)
        .where(and(eq(reviews.linkId, link.id), eq(reviews.status, "approved")));
      const newAvg = Number(scores.average || 0).toFixed(2);
      const totalRatings = Number(scores.total);

      await tx
        .update(telegramLinks)
        .set({ ratingAvg: newAvg, ratingCount: totalRatings })
        .where(eq(telegramLinks.id, link.id));

      return { review: updatedReview, newAvg, totalRatings };
    });

    if (!result) {
      return NextResponse.json({ success: false, error: "Comentário não encontrado." }, { status: 404, headers });
    }

    return NextResponse.json(
      {
        success: true,
        data: result.review,
        newAvg: result.newAvg,
        totalRatings: result.totalRatings,
        message: status === "approved" ? "Comentário aprovado e publicado." : "Comentário recusado.",
      },
      { headers }
    );
  } catch (error) {
    console.error("Error moderating review:", error);
    return NextResponse.json({ success: false, error: "Não foi possível atualizar o comentário." }, { status: 500, headers });
  }
}
