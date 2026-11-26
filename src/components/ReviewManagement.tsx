"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight, CircleAlert, Clock3, LoaderCircle, MessageSquare, RefreshCw, Search, Star, XCircle } from "lucide-react";

type ReviewStatus = "pending" | "approved" | "rejected";
type ReviewFilter = ReviewStatus | "all";

type ModerationReview = {
  id: number;
  linkId: number;
  linkTitle: string;
  authorName: string;
  rating: number;
  comment: string;
  status: ReviewStatus;
  createdAt: string;
};

type ReviewPage = {
  reviews: ModerationReview[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<ReviewStatus, number>;
};

interface ReviewManagementProps {
  onUnauthorized: () => void;
  onRefreshData: () => void;
  showToast?: (message: string) => void;
}

const STATUS_LABELS: Record<ReviewStatus, string> = {
  pending: "Pendente",
  approved: "Aprovado",
  rejected: "Rejeitado",
};

const STATUS_STYLES: Record<ReviewStatus, string> = {
  pending: "border-amber-400/25 bg-amber-500/10 text-amber-200",
  approved: "border-emerald-400/25 bg-emerald-500/10 text-emerald-200",
  rejected: "border-rose-400/25 bg-rose-500/10 text-rose-200",
};

const dateFormatter = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

function formatReviewDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Data indisponível" : dateFormatter.format(date);
}

export function ReviewManagement({ onUnauthorized, onRefreshData, showToast }: ReviewManagementProps) {
  const [status, setStatus] = useState<ReviewFilter>("pending");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ReviewPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyReviewId, setBusyReviewId] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const mutationPending = useRef(false);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [search]);

  useEffect(() => {
    const controller = new AbortController();
    const loadReviews = async () => {
      setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams({ status, q: query, page: String(page) });
        const response = await fetch(`/api/admin/reviews?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          onUnauthorized();
          return;
        }
        const payload = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || !payload.success) {
          throw new Error(payload.error || "Não foi possível carregar os comentários.");
        }
        const data: ReviewPage = payload.data;
        const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
        if (page > lastPage) {
          setPage(lastPage);
          return;
        }
        setResult(data);
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(loadError instanceof Error ? loadError.message : "Falha ao carregar os comentários.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    // Synchronize the selected server-side queue and cancel obsolete requests.
    void loadReviews();
    return () => controller.abort();
  }, [status, query, page, reloadKey, onUnauthorized]);

  const updateStatus = async (review: ModerationReview, nextStatus: "approved" | "rejected") => {
    if (mutationPending.current) return;
    mutationPending.current = true;
    setBusyReviewId(review.id);
    setActionError("");
    try {
      const response = await fetch(`/api/admin/reviews/${review.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (response.status === 401) {
        onUnauthorized();
        return;
      }
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Não foi possível atualizar o comentário.");
      }
      setReloadKey((previous) => previous + 1);
      onRefreshData();
      showToast?.(nextStatus === "approved" ? "Comentário aprovado e publicado." : "Comentário rejeitado. Ele não será exibido no aplicativo.");
    } catch (saveError) {
      const message = saveError instanceof Error ? saveError.message : "Falha ao atualizar o comentário.";
      setActionError(message);
      showToast?.(message);
    } finally {
      mutationPending.current = false;
      setBusyReviewId(null);
    }
  };

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;
  const controlsDisabled = busyReviewId !== null;
  const searchPending = search.trim() !== query;

  return (
    <section className="min-w-0 space-y-4" aria-label="Moderação de comentários">
      <div className="rounded-2xl border border-cyan-400/20 bg-cyan-500/10 p-4">
        <div className="flex items-start gap-3">
          <MessageSquare className="mt-0.5 h-5 w-5 shrink-0 text-cyan-200" aria-hidden="true" />
          <div className="min-w-0">
            <h4 className="text-sm font-bold text-white">Comentários e avaliações</h4>
            <p className="mt-1 text-xs leading-relaxed text-slate-300">Novos comentários só aparecem no aplicativo após aprovação. Apenas avaliações aprovadas entram na nota do link.</p>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2 text-center">
          {(["pending", "approved", "rejected"] as const).map((item) => (
            <button
              key={item}
              type="button"
              disabled={controlsDisabled}
              aria-pressed={status === item}
              onClick={() => { setStatus(item); setPage(1); setActionError(""); }}
              className={`min-w-0 rounded-xl border px-2 py-3 transition-colors disabled:opacity-50 ${status === item ? STATUS_STYLES[item] : "border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/10"}`}
            >
              <span className="block text-lg font-bold">{result ? result.counts[item] : "—"}</span>
              <span className="block text-[11px]">{item === "pending" ? "Pendentes" : item === "approved" ? "Aprovados" : "Rejeitados"}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
        <label className="relative flex min-w-0 flex-1">
          <span className="sr-only">Pesquisar comentários por texto, autor ou link</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            disabled={controlsDisabled}
            maxLength={200}
            placeholder="Buscar comentário, autor ou link..."
            className="glass-input w-full min-w-0 rounded-xl py-2.5 pl-9 pr-3 text-xs text-white placeholder:text-slate-400 disabled:opacity-50"
          />
        </label>
        <div className="flex min-w-0 gap-2">
          <select
            value={status}
            onChange={(event) => { setStatus(event.target.value as ReviewFilter); setPage(1); setActionError(""); }}
            disabled={controlsDisabled}
            aria-label="Filtrar comentários por status"
            className="glass-input min-w-0 flex-1 rounded-xl bg-slate-900 px-3 py-2.5 text-xs text-white disabled:opacity-50 sm:flex-none"
          >
            <option value="pending" className="bg-slate-900">Pendentes</option>
            <option value="approved" className="bg-slate-900">Aprovados</option>
            <option value="rejected" className="bg-slate-900">Rejeitados</option>
            <option value="all" className="bg-slate-900">Todos os status</option>
          </select>
          <button
            type="button"
            onClick={() => setReloadKey((previous) => previous + 1)}
            disabled={loading || controlsDisabled}
            className="glass-pill shrink-0 rounded-xl p-2.5 text-slate-300 hover:text-white disabled:opacity-50"
            aria-label="Atualizar comentários"
            title="Atualizar comentários"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {actionError && <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-500/10 p-3 text-xs text-rose-200">{actionError}</p>}

      {loading || searchPending ? (
        <div role="status" className="flex items-center justify-center gap-2 py-12 text-xs text-slate-300">
          <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando comentários...
        </div>
      ) : error ? (
        <div role="alert" className="rounded-2xl border border-rose-400/20 bg-rose-500/10 p-5 text-center">
          <CircleAlert className="mx-auto mb-2 h-5 w-5 text-rose-200" aria-hidden="true" />
          <p className="text-xs text-rose-200">{error}</p>
          <button type="button" onClick={() => setReloadKey((previous) => previous + 1)} className="mt-3 rounded-xl border border-white/15 px-4 py-2 text-xs text-white hover:bg-white/10">Tentar novamente</button>
        </div>
      ) : !result || result.reviews.length === 0 ? (
        <div role="status" className="rounded-2xl border border-white/10 bg-white/[0.03] p-6 text-center">
          <Clock3 className="mx-auto mb-3 h-6 w-6 text-cyan-200" aria-hidden="true" />
          <p className="text-sm font-semibold text-white">{query ? "Nenhum comentário encontrado" : status === "pending" ? "Nenhum comentário aguardando aprovação" : "Nenhum comentário neste filtro"}</p>
          <p className="mt-1 text-xs text-slate-400">{query ? "Tente outro nome, texto ou título de link." : status === "pending" ? "Os novos comentários enviados aparecerão aqui para análise." : "Altere o status para consultar outros comentários."}</p>
        </div>
      ) : (
        <>
          <p className="text-xs text-slate-400" role="status">{result.total} {result.total === 1 ? "comentário encontrado" : "comentários encontrados"}</p>
          <div className="space-y-3">
            {result.reviews.map((review) => (
              <article key={review.id} className="min-w-0 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h5 className="break-words text-sm font-semibold text-cyan-200 [overflow-wrap:anywhere]">{review.linkTitle}</h5>
                    <p className="mt-1 break-words text-xs text-slate-300 [overflow-wrap:anywhere]">{review.authorName || "Anônimo"}</p>
                    <time dateTime={review.createdAt} className="mt-1 block text-[11px] text-slate-400">{formatReviewDate(review.createdAt)}</time>
                  </div>
                  <span className={`w-fit shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${STATUS_STYLES[review.status]}`}>{STATUS_LABELS[review.status]}</span>
                </div>
                <div className="mt-3 flex items-center gap-1 text-amber-300" aria-label={`Avaliação: ${review.rating} de 5 estrelas`}>
                  {[1, 2, 3, 4, 5].map((star) => <Star key={star} className={`h-3.5 w-3.5 ${star <= review.rating ? "fill-amber-300" : "text-slate-600"}`} aria-hidden="true" />)}
                  <span className="ml-1 text-xs">{review.rating}/5</span>
                </div>
                <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-200 [overflow-wrap:anywhere]">{review.comment || "Avaliação sem comentário de texto."}</p>
                <div className="mt-4 flex flex-wrap gap-2 border-t border-white/10 pt-3">
                  {review.status !== "approved" && (
                    <button type="button" onClick={() => void updateStatus(review, "approved")} disabled={controlsDisabled} aria-label={`Aprovar comentário de ${review.authorName || "Anônimo"}`} className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-xl border border-emerald-400/25 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 sm:flex-none">
                      {busyReviewId === review.id ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />} Aprovar
                    </button>
                  )}
                  {review.status !== "rejected" && (
                    <button type="button" onClick={() => void updateStatus(review, "rejected")} disabled={controlsDisabled} aria-label={`Rejeitar comentário de ${review.authorName || "Anônimo"}`} className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50 sm:flex-none">
                      {busyReviewId === review.id ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <XCircle className="h-4 w-4" aria-hidden="true" />} Rejeitar
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
          {totalPages > 1 && (
            <nav aria-label="Páginas de comentários" className="flex items-center justify-between gap-2 pt-1">
              <button type="button" onClick={() => setPage((previous) => previous - 1)} disabled={page <= 1 || controlsDisabled} className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-white/10 px-3 py-2 text-xs text-slate-200 hover:bg-white/10 disabled:opacity-40"><ChevronLeft className="h-4 w-4" aria-hidden="true" /> Anterior</button>
              <span className="text-center text-xs text-slate-400">Página {page} de {totalPages}</span>
              <button type="button" onClick={() => setPage((previous) => previous + 1)} disabled={page >= totalPages || controlsDisabled} className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-white/10 px-3 py-2 text-xs text-slate-200 hover:bg-white/10 disabled:opacity-40">Próxima <ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
