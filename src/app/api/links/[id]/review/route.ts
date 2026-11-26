import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { telegramLinks, reviews } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { asOptionalTrimmedString, asTrimmedString, parseBoundedInteger } from "@/app/api/_lib/validation";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const linkId = parseBoundedInteger(id, { min: 1, max: Number.MAX_SAFE_INTEGER });

    if (linkId === null) {
      return NextResponse.json({ success: false, error: "ID inválido" }, { status: 400 });
    }

    const [link] = await db
      .select({ id: telegramLinks.id })
      .from(telegramLinks)
      .where(and(eq(telegramLinks.id, linkId), eq(telegramLinks.status, "approved")));
    if (!link) {
      return NextResponse.json({ success: false, error: "Link não encontrado" }, { status: 404 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: "Corpo da requisição inválido." }, { status: 400 });
    }
    const { authorName = "Usuário", rating = 5, comment } = body;

    const cleanComment = asTrimmedString(comment, 2_000);
    if (!cleanComment) {
      return NextResponse.json({ success: false, error: "O comentário é obrigatório." }, { status: 400 });
    }

    const numRating = parseBoundedInteger(rating, { min: 1, max: 5 });
    if (numRating === null) {
      return NextResponse.json({ success: false, error: "A avaliação deve ser um número inteiro entre 1 e 5." }, { status: 400 });
    }
    const cleanAuthorName = asOptionalTrimmedString(authorName, 100) || "Usuário";
    if (authorName !== undefined && authorName !== null && authorName !== "" && !asOptionalTrimmedString(authorName, 100)) {
      return NextResponse.json({ success: false, error: "Nome do autor inválido." }, { status: 400 });
    }

    // The public request cannot choose its moderation status.
    const [newReview] = await db
      .insert(reviews)
      .values({
        linkId,
        authorName: cleanAuthorName,
        rating: numRating,
        comment: cleanComment,
        status: "pending",
      })
      .returning();

    // Public scores change only when an authenticated moderator approves a review.
    return NextResponse.json(
      {
        success: true,
        data: newReview,
        message: "Comentário enviado para análise. Ele aparecerá após aprovação.",
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("Error creating review:", error);
    return NextResponse.json({ success: false, error: "Erro ao enviar avaliação" }, { status: 500 });
  }
}
