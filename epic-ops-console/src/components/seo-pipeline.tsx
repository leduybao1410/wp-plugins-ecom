"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { apiFetch } from "@/lib/api";
import {
  SEO_LOCALES,
  collectSeoBlockers,
  formatSeoTimestamp,
  normalizeSeoState,
  seoScheduleRows,
  seoStatusLabel,
  seoStatusTone,
  shortHash,
  validateSeoControlInput,
} from "@/lib/seo-pipeline.js";

type SeoState = ReturnType<typeof normalizeSeoState>;

async function readJson(response: Response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || payload.message || "Không tải được trạng thái SEO");
    Object.assign(error, { status: response.status, code: payload.code });
    throw error;
  }
  return payload;
}

function StatusBadge({ status }: { status: string }) {
  return <span className="status" data-status={seoStatusTone(status)}>{seoStatusLabel(status)}</span>;
}

function EvidenceList({ items }: { items: SeoState["candidates"][number]["evidence"] }) {
  if (!items.length) return <span className="muted">Chưa có bằng chứng nguồn.</span>;
  return <ul className="seo-evidence-list" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
    {items.slice(0, 6).map((item, index) => (
      <li key={`${item.id}-${index}`}>
        <span>{item.text}</span>{" "}
        {item.source ? <a href={item.source} target="_blank" rel="noreferrer noopener">Nguồn ↗</a> : null}
        {item.asOf ? <span className="muted"> · {item.asOf}</span> : null}
      </li>
    ))}
  </ul>;
}

function LocaleChips({ candidate }: { candidate: SeoState["candidates"][number] }) {
  return <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
    {SEO_LOCALES.map((locale) => {
      const entry = candidate.locales.find((item) => item.locale === locale);
      const label = entry ? `${locale}${entry.validated ? " ✓" : ""}` : `${locale} ·`;
      return <span key={locale} className="status" data-status={entry ? (entry.validated ? "approved" : "pending") : "failed"} title={entry ? `${entry.slug} · ${entry.status}` : "Chưa có bản nháp"}>{label}</span>;
    })}
  </div>;
}

export function SeoPipeline() {
  const [data, setData] = useState<SeoState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hold, setHold] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const payload = await readJson(await apiFetch("/api/dashboard/seo/state", { cache: "no-store", signal }));
      const normalized = normalizeSeoState(payload);
      setData(normalized);
      setPaused(normalized.controls.paused);
      setHold(normalized.controls.hold);
      setReason(normalized.controls.reason);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setError(cause instanceof Error ? cause.message : "Không tải được trạng thái SEO");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => { void load(controller.signal); }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load, reloadKey]);

  async function saveControls(event: FormEvent) {
    event.preventDefault();
    setError("");
    setNotice("");
    try {
      const payload = validateSeoControlInput({ paused, hold, reason });
      setSaving(true);
      await readJson(await apiFetch("/api/dashboard/seo/controls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }));
      setNotice(payload.paused || payload.hold ? "Đã cập nhật điều khiển tạm dừng/giữ lại." : "Đã cập nhật điều khiển đường chạy SEO.");
      setReloadKey((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Không cập nhật được điều khiển SEO");
    } finally {
      setSaving(false);
    }
  }

  if (!data && loading) return <section className="card section-card" aria-busy="true"><p className="muted">Đang tải trạng thái đường chạy SEO…</p></section>;
  if (!data && error) return <div className="error-box" role="alert">{error} <button className="text-link" type="button" onClick={() => setReloadKey((value) => value + 1)}>Thử lại</button></div>;
  if (!data) return <p className="empty">Chưa có dữ liệu đường chạy SEO.</p>;

  const blockers = collectSeoBlockers(data);
  const scheduleRows = seoScheduleRows(data.schedule);
  const active = data.controls.paused || data.controls.hold;

  return <div className="seo-pipeline" aria-label="Đường chạy SEO tự động">
    <div className="toolbar" style={{ marginBottom: 14 }}>
      <div>
        <strong>Đường chạy SEO tự động</strong>
        <div className="muted">So sánh Search Console thứ Ba 09:00, tự xuất bản đúng bộ 7 bản thứ Năm 09:00; mọi thao tác ghi bài đi qua Rust MCP.</div>
      </div>
      <button className="quiet-button" type="button" onClick={() => setReloadKey((value) => value + 1)} disabled={loading}>
        <RefreshCw size={14} aria-hidden="true" />{loading ? "Đang tải…" : "Làm mới"}
      </button>
    </div>

    {(data.controls.paused || data.controls.hold) && <div className="warning-box" role="status" style={{ marginBottom: 14 }}>
      <TriangleAlert size={17} aria-hidden="true" />
      <span>
        {data.controls.paused ? "Đường chạy đang tạm dừng" : "Đường chạy đang bị giữ lại"}.
        {data.controls.reason ? ` Lý do: ${data.controls.reason}` : ""}
        {data.controls.updatedAt ? ` · ${formatSeoTimestamp(data.controls.updatedAt)}` : ""}
      </span>
    </div>}
    {notice && <div className="warning-box" role="status" style={{ marginBottom: 14 }}>{notice}</div>}
    {error && <div className="error-box" role="alert" style={{ marginBottom: 14 }}>{error} <button className="text-link" type="button" onClick={() => setReloadKey((value) => value + 1)}>Thử lại</button></div>}

    <div className="summary-grid">
      <section className="card section-card" aria-labelledby="seo-controls-heading">
        <h2 id="seo-controls-heading">Điều khiển</h2>
        <form onSubmit={saveControls} style={{ display: "grid", gap: 10 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" checked={paused} onChange={(event) => setPaused(event.target.checked)} /> Tạm dừng nhận việc mới
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" checked={hold} onChange={(event) => setHold(event.target.checked)} /> Giữ các lượt đang chạy
          </label>
          <label htmlFor="seo-control-reason">Lý do</label>
          <textarea id="seo-control-reason" value={reason} maxLength={500} rows={3} onChange={(event) => setReason(event.target.value)} placeholder="Bắt buộc khi tạm dừng hoặc giữ lại" />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="action-button" type="submit" disabled={saving}>{saving ? "Đang lưu…" : "Áp dụng"}</button>
            <button className="quiet-button" type="button" disabled={saving} onClick={() => { setPaused(false); setHold(false); setReason((current) => current || "Mở lại đường chạy SEO"); }}>Mở lại</button>
          </div>
          <div className="muted" aria-live="polite">{active ? "Mọi claim, chốt đề bài, lưu/kiểm duyệt bản nháp và xuất bản đang bị chặn." : "Đường chạy đang mở; vẫn cần đủ bằng chứng, 7 ngôn ngữ và khóa riêng."}</div>
        </form>
      </section>

      <section className="card section-card" aria-labelledby="seo-credentials-heading">
        <h2 id="seo-credentials-heading">Khóa và quyền ghi</h2>
        <div className="alert-row"><span>Khóa tạo bản nháp</span><span className="status" data-status={data.credentials.draftConfigured ? "approved" : "failed"}>{data.credentials.draftConfigured ? "Đã cấu hình" : "Thiếu cấu hình"}</span></div>
        <div className="alert-row"><span>Khóa xuất bản</span><span className="status" data-status={data.credentials.publishConfigured ? "approved" : "failed"}>{data.credentials.publishConfigured ? "Đã cấu hình" : "Thiếu cấu hình"}</span></div>
        <div className="alert-row"><span>Hai khóa tách quyền</span><span className="status" data-status={data.credentials.separate ? "approved" : "failed"}>{data.credentials.separate ? "Tách biệt" : "Đang trùng nhau"}</span></div>
        <details><summary>Thông số kỹ thuật an toàn</summary><p className="muted">Giá trị khóa không bao giờ được trả về giao diện. Cấu hình qua EPIC_SEO_DRAFT_KEY và EPIC_SEO_PUBLISH_KEY (hoặc option WordPress tương ứng).</p></details>
      </section>

      <section className="card section-card" aria-labelledby="seo-summary-heading">
        <h2 id="seo-summary-heading">Tóm tắt</h2>
        <div className="alert-row"><span>Chủ đề đã nhận</span><strong>{data.summary.candidatesTotal}</strong></div>
        <div className="alert-row"><span>Claim đang hiệu lực</span><strong>{data.summary.activeClaims}</strong></div>
        <div className="alert-row"><span>Phiếu xuất bản</span><strong>{data.summary.receiptsTotal}</strong></div>
        <div className="alert-row"><span>Phiếu cần đối soát</span><strong>{data.summary.uncertainReceipts}</strong></div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
          {Object.entries(data.summary.byStatus).map(([status, count]) => <span key={status} className="status" data-status={seoStatusTone(status)}>{seoStatusLabel(status)}: {count}</span>)}
        </div>
      </section>
    </div>

    <section className="card section-card" style={{ marginTop: 16 }} aria-labelledby="seo-schedule-heading">
      <h2 id="seo-schedule-heading">Lịch vận hành ({data.schedule.timezone})</h2>
      <div className="table-wrap"><table><thead><tr><th>Giai đoạn</th><th>Khung giờ</th></tr></thead><tbody>
        {scheduleRows.map((row) => <tr key={row.id}><td>{row.label}</td><td>{row.value}</td></tr>)}
      </tbody></table></div>
    </section>

    <section className="card section-card" style={{ marginTop: 16 }} aria-labelledby="seo-blockers-heading">
      <h2 id="seo-blockers-heading">Chặn và cần xử lý ({blockers.length})</h2>
      {!blockers.length ? <p className="empty">Không có chặn nào được báo cáo.</p> : <div style={{ display: "grid", gap: 8 }}>
        {blockers.map((blocker, index) => <div key={`${blocker.code}-${index}`} className="alert-row">
          <span><strong>{blocker.code}</strong> — {blocker.message}{blocker.context ? ` · ${blocker.context}` : ""}{blocker.locales?.length ? ` · ${blocker.locales.join(", ")}` : ""}</span>
        </div>)}
      </div>}
    </section>

    <section className="card section-card" style={{ marginTop: 16 }} aria-labelledby="seo-candidates-heading">
      <h2 id="seo-candidates-heading">Đề bài, bằng chứng và 7 ngôn ngữ</h2>
      {!data.candidates.length ? <p className="empty">Chưa có chủ đề SEO nào được nhận.</p> : <div className="table-wrap"><table>
        <thead><tr><th>Chủ đề</th><th>Hành động</th><th>Trạng thái</th><th>Đề bài & bằng chứng</th><th>7 ngôn ngữ</th><th>Chặn</th><th>Cập nhật</th></tr></thead>
        <tbody>{data.candidates.map((candidate) => <tr key={candidate.id || `${candidate.topicKey}-${candidate.updatedAt}`}>
          <td>
            <strong>{candidate.baseSlug || shortHash(candidate.topicKey)}</strong>
            <div className="muted">{candidate.topicKey}</div>
            <div className="muted">{candidate.destinationUrl}</div>
          </td>
          <td>{seoStatusLabel(candidate.action)}</td>
          <td><StatusBadge status={candidate.status} /></td>
          <td>
            <div className="muted">v{candidate.briefVersion} · {shortHash(candidate.briefHash)}</div>
            {candidate.evidence.length > 0 && <details><summary>{candidate.evidence.length} nguồn đã xác minh</summary><EvidenceList items={candidate.evidence} /></details>}
          </td>
          <td><LocaleChips candidate={candidate} /></td>
          <td>{candidate.blockers.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{candidate.blockers.map((blocker, index) => <li key={`${blocker.code}-${index}`}>{blocker.code}</li>)}</ul> : <span className="muted">—</span>}</td>
          <td>{formatSeoTimestamp(candidate.updatedAt)}</td>
        </tr>)}</tbody>
      </table></div>}
    </section>

    <section className="card section-card" style={{ marginTop: 16 }} aria-labelledby="seo-receipts-heading">
      <h2 id="seo-receipts-heading">Phiếu xuất bản bền vững</h2>
      {!data.receipts.length ? <p className="empty">Chưa có phiếu xuất bản nào.</p> : <div className="table-wrap"><table>
        <thead><tr><th>Khóa xuất bản</th><th>Chủ đề</th><th>Trạng thái</th><th>Số lần thử</th><th>Bài đã ghi</th><th>Lỗi/đối soát</th><th>Cập nhật</th></tr></thead>
        <tbody>{data.receipts.map((receipt) => <tr key={receipt.publicationKeyHash}>
          <td><code title={receipt.publicationKeyHash}>{shortHash(receipt.publicationKeyHash)}</code></td>
          <td><code title={receipt.candidateId}>{shortHash(receipt.candidateId)}</code></td>
          <td><StatusBadge status={receipt.status} /></td>
          <td>{receipt.attempts}</td>
          <td>{receipt.posts.length ? receipt.posts.map((post) => `${post.locale}:${post.postId ?? "?"}${post.status ? `(${post.status})` : ""}`).join(", ") : "—"}</td>
          <td>{receipt.lastError || "—"}</td>
          <td>{formatSeoTimestamp(receipt.updatedAt)}{receipt.completedAt ? <div className="muted">Xong: {formatSeoTimestamp(receipt.completedAt)}</div> : null}</td>
        </tr>)}</tbody>
      </table></div>}
    </section>
  </div>;
}
