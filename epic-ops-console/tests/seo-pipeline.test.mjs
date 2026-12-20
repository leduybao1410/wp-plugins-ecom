import test from "node:test";
import assert from "node:assert/strict";
import {
  SEO_LOCALES,
  candidateLocaleLabel,
  collectSeoBlockers,
  formatSeoTimestamp,
  normalizeSeoState,
  seoScheduleRows,
  seoStatusLabel,
  seoStatusTone,
  shortHash,
  validateSeoControlInput,
} from "../src/lib/seo-pipeline.js";

const payload = {
  controls: { paused: false, hold: true, reason: "Chờ đối soát", updated_at: "2026-12-20T02:00:00+00:00" },
  credentials: { draft_configured: true, publish_configured: true, separate: true },
  schedule: {
    timezone: "Asia/Ho_Chi_Minh",
    compare_day: "Tuesday",
    compare_time: "09:00",
    compare_window_days: 28,
    publish_day: "Thursday",
    publish_time: "09:00",
    publish_window_hours: 72,
    verify_at: "09:15",
    propagation_recheck_minutes: 90,
    review_days: [28, 56],
    weekly_new_topic_limit: 1,
    rolling_window_days: 7,
    required_locales: [...SEO_LOCALES],
  },
  summary: { candidates_total: 3, active_claims: 1, receipts_total: 2, uncertain_receipts: 1, by_status: { drafted: 1, published: 2, bad: "x" } },
  candidates: [
    {
      id: "cand-1",
      topic_key: "bao-quan-hat-ca-phe",
      intent_key: "bao-quan",
      destination_url: "https://www.epicroastery.coffee/vi/news/bao-quan-hat-ca-phe",
      action: "create",
      base_slug: "bao-quan-hat-ca-phe",
      status: "drafted",
      brief_version: 2,
      brief_hash: "a".repeat(64),
      evidence: [{ id: "f1", text: "EPIC rang mẻ nhỏ", source: "https://www.epicroastery.coffee/vi/roastery", asOf: "2026-12-20" }],
      locales: [{ locale: "vi", post_id: 10, slug: "bao-quan-hat-ca-phe", status: "validated", revision: 2, validated: true, content_hash: "b".repeat(64) }],
      missing_locales: ["en", "ru", "hi", "zh", "ko", "ja"],
      blockers: [],
      correction_passes: 1,
      updated_at: "2026-12-20T02:00:00+00:00",
    },
    {
      id: "cand-2",
      base_slug: "bi-giu",
      status: "held",
      blockers: [{ code: "edits_after_validation", message: "Bị sửa sau kiểm duyệt" }],
      updated_at: "invalid-date",
    },
  ],
  receipts: [
    { publication_key_hash: "c".repeat(64), candidate_id: "cand-1", status: "uncertain", attempts: 1, last_error: "partial", posts: [{ locale: "vi", post_id: 10, status: "publish" }], updated_at: "2026-12-20T02:00:00+00:00" },
    { publication_key_hash: "d".repeat(64), candidate_id: "cand-2", status: "published", attempts: 1, posts: [] },
  ],
  blockers: [{ code: "pipeline_held", message: "Đang giữ" }],
};

test("status labels and tones cover known and unknown statuses", () => {
  assert.equal(seoStatusLabel("published"), "Đã xuất bản");
  assert.equal(seoStatusLabel("create"), "Bài mới");
  assert.equal(seoStatusLabel("unknown-state"), "unknown-state");
  assert.equal(seoStatusLabel(""), "Chưa rõ");
  assert.equal(seoStatusTone("published"), "approved");
  assert.equal(seoStatusTone("held"), "failed");
  assert.equal(seoStatusTone("new"), "pending");
});

test("control input validates booleans and requires a reason when blocking", () => {
  assert.deepEqual(validateSeoControlInput({ paused: true, reason: "  Kiểm tra nguồn  " }), { paused: true, reason: "Kiểm tra nguồn" });
  assert.deepEqual(validateSeoControlInput({ paused: false, hold: false }), { paused: false, hold: false, reason: "" });
  assert.throws(() => validateSeoControlInput({}), /ít nhất/i);
  assert.throws(() => validateSeoControlInput({ paused: "yes" }), /không hợp lệ/i);
  assert.throws(() => validateSeoControlInput({ hold: true, reason: " " }), /lý do/i);
  assert.throws(() => validateSeoControlInput({ paused: false, reason: "x".repeat(501) }), /500/);
});

test("normalizeSeoState tolerates partial payloads and shapes candidate/receipt data", () => {
  const state = normalizeSeoState(payload);
  assert.equal(state.controls.hold, true);
  assert.equal(state.credentials.separate, true);
  assert.deepEqual(state.summary.byStatus, { drafted: 1, published: 2 });
  assert.equal(state.candidates.length, 2);
  assert.equal(state.candidates[0].evidence[0].source, "https://www.epicroastery.coffee/vi/roastery");
  assert.equal(state.candidates[0].locales[0].validated, true);
  assert.equal(state.candidates[1].statusLabel, "Đang giữ lại");
  assert.equal(state.receipts[0].statusTone, "failed");
  const empty = normalizeSeoState(null);
  assert.equal(empty.controls.paused, false);
  assert.equal(empty.schedule.timezone, "Asia/Ho_Chi_Minh");
  assert.equal(empty.schedule.requiredLocales.length, 0);
  assert.deepEqual(empty.candidates, []);
  assert.match(seoScheduleRows(empty.schedule)[0].value, /Thứ Ba 09:00/);
});

test("schedule rows render Vietnam operating windows", () => {
  const rows = seoScheduleRows(normalizeSeoState(payload).schedule);
  assert.equal(rows.length, 5);
  assert.match(rows[0].value, /28 ngày/);
  assert.match(rows[1].value, /Thứ Năm 09:00/);
  assert.match(rows[2].value, /09:15/);
  assert.match(rows[2].value, /90 phút/);
  assert.match(rows[3].value, /28 và 56 ngày/);
  assert.match(rows[4].value, /1 chủ đề mới/);
  const fallback = seoScheduleRows({});
  assert.match(fallback[3].value, /28 và 56 ngày/);
});

test("collectSeoBlockers merges global, candidate locale/held and receipt blockers", () => {
  const blockers = collectSeoBlockers(payload);
  assert.ok(blockers.some((b) => b.code === "pipeline_held"));
  assert.ok(blockers.some((b) => b.code === "edits_after_validation" && b.context === "bi-giu"));
  assert.ok(blockers.some((b) => b.code === "incomplete_locales" && b.context === "bao-quan-hat-ca-phe"));
  assert.ok(blockers.some((b) => b.code === "publication_receipt_needs_reconcile"));
  // A published candidate with no missing locales adds no locale blocker.
  const clean = collectSeoBlockers({ candidates: [{ id: "ok", base_slug: "ok", status: "published", missing_locales: [] }] });
  assert.deepEqual(clean, []);
});

test("formatting helpers render hashes, timestamps and locale summaries", () => {
  assert.equal(shortHash(""), "—");
  assert.equal(shortHash("0123456789abcdefghij"), "0123456789ab…ghij");
  assert.equal(shortHash("short"), "short");
  assert.equal(formatSeoTimestamp(""), "—");
  assert.equal(formatSeoTimestamp("not-a-date"), "not-a-date");
  assert.doesNotMatch(formatSeoTimestamp("2026-12-20T02:00:00+00:00"), /—/);
  const candidate = { locales: [{ locale: "vi", validated: true, status: "validated" }, { locale: "en", validated: false, status: "draft" }] };
  assert.equal(candidateLocaleLabel(candidate, "vi"), "vi · đạt");
  assert.equal(candidateLocaleLabel(candidate, "en"), "en · draft");
  assert.equal(candidateLocaleLabel(candidate, "ja"), "ja · thiếu");
  assert.equal(candidateLocaleLabel({}, "ja"), "ja · thiếu");
});
