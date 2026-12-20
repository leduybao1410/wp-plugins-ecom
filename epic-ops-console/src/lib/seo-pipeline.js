/**
 * Pure view-model and form-validation helpers for the Marketing → SEO
 * monitoring panel. The Rust `epic-seo` contract remains the source of truth;
 * every write is still authenticated and re-validated server-side.
 */

export const SEO_LOCALES = Object.freeze(["vi", "en", "ru", "hi", "zh", "ko", "ja"]);
export const SEO_REASON_MAX = 500;

const STATUS_LABELS = Object.freeze({
  claimed: "Đã nhận việc",
  brief_frozen: "Đã chốt đề bài",
  drafted: "Đã có bản nháp",
  validated: "Đã kiểm duyệt",
  held: "Đang giữ lại",
  published: "Đã xuất bản",
  needs_reconcile: "Cần đối soát",
  pending: "Đang chờ",
  uncertain: "Chưa chắc chắn",
  partial: "Xuất bản một phần",
  failed: "Thất bại",
  archived: "Đã lưu trữ",
  rejected: "Bị từ chối",
  active: "Đang hiệu lực",
  completed: "Hoàn tất",
  expired: "Hết hạn",
  create: "Bài mới",
  refresh: "Làm mới bài cũ",
});

const STATUS_TONES = Object.freeze({
  published: "approved",
  validated: "approved",
  completed: "approved",
  drafted: "pending",
  brief_frozen: "pending",
  claimed: "pending",
  pending: "pending",
  held: "failed",
  needs_reconcile: "failed",
  uncertain: "failed",
  partial: "failed",
  failed: "failed",
  expired: "failed",
  rejected: "failed",
});

export function seoStatusLabel(status) {
  if (typeof status !== "string" || !status.trim()) return "Chưa rõ";
  return STATUS_LABELS[status] ?? status;
}

export function seoStatusTone(status) {
  return STATUS_TONES[status] ?? "pending";
}

/**
 * Validate the pause/hold control form before posting to the BFF.
 * @param {{paused?: unknown, hold?: unknown, reason?: unknown}} input
 * @returns {{paused?: boolean, hold?: boolean, reason: string}}
 */
export function validateSeoControlInput(input = {}) {
  const record = asRecord(input);
  const hasPausedProp = Object.prototype.hasOwnProperty.call(record, "paused");
  const hasHoldProp = Object.prototype.hasOwnProperty.call(record, "hold");
  if (!hasPausedProp && !hasHoldProp) {
    throw new Error("Chọn ít nhất một trạng thái tạm dừng hoặc giữ lại.");
  }
  if ((hasPausedProp && typeof record.paused !== "boolean") || (hasHoldProp && typeof record.hold !== "boolean")) {
    throw new Error("Trạng thái điều khiển không hợp lệ.");
  }
  const hasPaused = hasPausedProp;
  const hasHold = hasHoldProp;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length > SEO_REASON_MAX) {
    throw new Error(`Lý do tối đa ${SEO_REASON_MAX} ký tự.`);
  }
  if ((input.paused === true || input.hold === true) && !reason) {
    throw new Error("Nhập lý do khi tạm dừng hoặc giữ lại đường chạy SEO.");
  }
  /** @type {{paused?: boolean, hold?: boolean, reason: string}} */
  const payload = { reason };
  if (hasPaused) payload.paused = input.paused;
  if (hasHold) payload.hold = input.hold;
  return payload;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function normalizeEvidence(item) {
  const record = asRecord(item);
  return {
    id: typeof record.id === "string" ? record.id : "",
    text: typeof record.text === "string" ? record.text : "",
    source: typeof record.source === "string" ? record.source : "",
    asOf: typeof record.asOf === "string" ? record.asOf : "",
  };
}

function normalizeBlocker(item) {
  const record = asRecord(item);
  return {
    code: typeof record.code === "string" ? record.code : "blocked",
    message: typeof record.message === "string" ? record.message : "Đường chạy đang bị chặn.",
    locales: asArray(record.locales).filter((locale) => typeof locale === "string"),
  };
}

function normalizeCandidate(item) {
  const record = asRecord(item);
  const status = typeof record.status === "string" ? record.status : "";
  const evidence = asArray(record.evidence).map(normalizeEvidence);
  const locales = asArray(record.locales).map((locale) => {
    const entry = asRecord(locale);
    return {
      locale: typeof entry.locale === "string" ? entry.locale : "",
      postId: typeof entry.post_id === "number" ? entry.post_id : null,
      slug: typeof entry.slug === "string" ? entry.slug : "",
      status: typeof entry.status === "string" ? entry.status : "",
      revision: typeof entry.revision === "number" ? entry.revision : 0,
      validated: entry.validated === true,
      contentHash: typeof entry.content_hash === "string" ? entry.content_hash : "",
    };
  });
  const missing = asArray(record.missing_locales).filter((locale) => typeof locale === "string");
  return {
    id: typeof record.id === "string" ? record.id : "",
    topicKey: typeof record.topic_key === "string" ? record.topic_key : "",
    intentKey: typeof record.intent_key === "string" ? record.intent_key : "",
    destinationUrl: typeof record.destination_url === "string" ? record.destination_url : "",
    action: typeof record.action === "string" ? record.action : "",
    baseSlug: typeof record.base_slug === "string" ? record.base_slug : "",
    category: typeof record.category === "string" ? record.category : "",
    status,
    statusLabel: seoStatusLabel(status),
    statusTone: seoStatusTone(status),
    briefVersion: typeof record.brief_version === "number" ? record.brief_version : 0,
    briefHash: typeof record.brief_hash === "string" ? record.brief_hash : "",
    evidence,
    locales,
    missingLocales: missing,
    blockers: asArray(record.blockers).map(normalizeBlocker),
    publicationKeyHash: typeof record.publication_key_hash === "string" ? record.publication_key_hash : "",
    correctionPasses: typeof record.correction_passes === "number" ? record.correction_passes : 0,
    updatedAt: typeof record.updated_at === "string" ? record.updated_at : "",
  };
}

function normalizeReceipt(item) {
  const record = asRecord(item);
  const status = typeof record.status === "string" ? record.status : "";
  return {
    publicationKeyHash: typeof record.publication_key_hash === "string" ? record.publication_key_hash : "",
    candidateId: typeof record.candidate_id === "string" ? record.candidate_id : "",
    status,
    statusLabel: seoStatusLabel(status),
    statusTone: seoStatusTone(status),
    attempts: typeof record.attempts === "number" ? record.attempts : 0,
    lastError: typeof record.last_error === "string" ? record.last_error : "",
    posts: asArray(record.posts).map((post) => {
      const p = asRecord(post);
      return {
        locale: typeof p.locale === "string" ? p.locale : "",
        postId: typeof p.post_id === "number" ? p.post_id : null,
        slug: typeof p.wordpress_slug === "string" ? p.wordpress_slug : "",
        status: typeof p.status === "string" ? p.status : "",
      };
    }),
    createdAt: typeof record.created_at === "string" ? record.created_at : "",
    updatedAt: typeof record.updated_at === "string" ? record.updated_at : "",
    completedAt: typeof record.completed_at === "string" ? record.completed_at : "",
  };
}

/**
 * Normalize the Rust admin state payload into the exact shape rendered by the
 * SEO panel, tolerating older/partial responses until the backend is deployed.
 */
export function normalizeSeoState(payload) {
  const record = asRecord(payload);
  const controls = asRecord(record.controls);
  const credentials = asRecord(record.credentials);
  const schedule = asRecord(record.schedule);
  const summary = asRecord(record.summary);
  const byStatus = {};
  for (const [key, value] of Object.entries(asRecord(summary.by_status))) {
    if (typeof value === "number") byStatus[key] = value;
  }
  return {
    controls: {
      paused: controls.paused === true,
      hold: controls.hold === true,
      reason: typeof controls.reason === "string" ? controls.reason : "",
      updatedAt: typeof controls.updated_at === "string" ? controls.updated_at : "",
    },
    credentials: {
      draftConfigured: credentials.draft_configured === true,
      publishConfigured: credentials.publish_configured === true,
      separate: credentials.separate !== false,
    },
    schedule: {
      timezone: typeof schedule.timezone === "string" ? schedule.timezone : "Asia/Ho_Chi_Minh",
      compareDay: typeof schedule.compare_day === "string" ? schedule.compare_day : "Tuesday",
      compareTime: typeof schedule.compare_time === "string" ? schedule.compare_time : "09:00",
      compareWindowDays: typeof schedule.compare_window_days === "number" ? schedule.compare_window_days : 28,
      publishDay: typeof schedule.publish_day === "string" ? schedule.publish_day : "Thursday",
      publishTime: typeof schedule.publish_time === "string" ? schedule.publish_time : "09:00",
      publishWindowHours: typeof schedule.publish_window_hours === "number" ? schedule.publish_window_hours : 72,
      verifyAt: typeof schedule.verify_at === "string" ? schedule.verify_at : "09:15",
      propagationRecheckMinutes: typeof schedule.propagation_recheck_minutes === "number" ? schedule.propagation_recheck_minutes : 90,
      reviewDays: asArray(schedule.review_days).filter((day) => typeof day === "number"),
      weeklyNewTopicLimit: typeof schedule.weekly_new_topic_limit === "number" ? schedule.weekly_new_topic_limit : 1,
      rollingWindowDays: typeof schedule.rolling_window_days === "number" ? schedule.rolling_window_days : 7,
      requiredLocales: asArray(schedule.required_locales).filter((locale) => typeof locale === "string"),
    },
    summary: {
      candidatesTotal: typeof summary.candidates_total === "number" ? summary.candidates_total : 0,
      activeClaims: typeof summary.active_claims === "number" ? summary.active_claims : 0,
      receiptsTotal: typeof summary.receipts_total === "number" ? summary.receipts_total : 0,
      uncertainReceipts: typeof summary.uncertain_receipts === "number" ? summary.uncertain_receipts : 0,
      byStatus,
    },
    candidates: asArray(record.candidates).map(normalizeCandidate),
    receipts: asArray(record.receipts).map(normalizeReceipt),
    blockers: asArray(record.blockers).map(normalizeBlocker),
  };
}

/** Human-readable schedule rows for the Marketing → SEO monitoring panel. */
export function seoScheduleRows(schedule) {
  const value = asRecord(schedule);
  const compareDay = value.compareDay === "Tuesday" ? "Thứ Ba" : value.compareDay ?? "Thứ Ba";
  const publishDay = value.publishDay === "Thursday" ? "Thứ Năm" : value.publishDay ?? "Thứ Năm";
  const compareWindow = value.compareWindowDays ?? 28;
  const publishWindow = value.publishWindowHours ?? 72;
  const verifyAt = value.verifyAt ?? "09:15";
  const recheck = value.propagationRecheckMinutes ?? 90;
  const reviews = asArray(value.reviewDays).filter((day) => typeof day === "number");
  return [
    { id: "compare", label: "Phân tích Search Console", value: `${compareDay} ${value.compareTime ?? "09:00"} — so sánh 2 cửa sổ ${compareWindow} ngày` },
    { id: "publish", label: "Tự động xuất bản bộ 7 bản", value: `${publishDay} ${value.publishTime ?? "09:00"} — trong cửa sổ ${publishWindow} giờ` },
    { id: "verify", label: "Kiểm tra trang công khai", value: `Sau xuất bản lúc ${verifyAt}, kiểm tra lại lan truyền sau ${recheck} phút` },
    { id: "review", label: "Đánh giá hiệu quả", value: reviews.length ? `${reviews.join(" và ")} ngày sau xuất bản` : "28 và 56 ngày sau xuất bản" },
    { id: "limits", label: "Giới hạn tuần", value: `Tối đa ${value.weeklyNewTopicLimit ?? 1} chủ đề mới mỗi tuần, cửa sổ cuộn ${value.rollingWindowDays ?? 7} ngày` },
  ];
}

/**
 * Flatten every blocker that should be visible to operations.
 * @returns {Array<{code: string, message: string, locales: string[], context?: string}>}
 */
export function collectSeoBlockers(state) {
  const normalized = normalizeSeoState(state);
  /** @type {Array<{code: string, message: string, locales: string[], context?: string}>} */
  const items = normalized.blockers.map((item) => ({ ...item }));
  for (const candidate of normalized.candidates) {
    for (const blocker of candidate.blockers) {
      items.push({ ...blocker, context: candidate.baseSlug || candidate.topicKey || candidate.id });
    }
    if (candidate.missingLocales.length && !candidate.blockers.some((b) => b.code === "incomplete_locales") && candidate.status !== "published") {
      items.push({
        code: "incomplete_locales",
        message: `Thiếu ${candidate.missingLocales.length} ngôn ngữ trong bộ 7 bản.`,
        locales: candidate.missingLocales,
        context: candidate.baseSlug || candidate.topicKey || candidate.id,
      });
    }
  }
  for (const receipt of normalized.receipts) {
    if (["pending", "uncertain", "partial"].includes(receipt.status)) {
      items.push({
        code: "publication_receipt_needs_reconcile",
        message: `Phiếu xuất bản ${receipt.publicationKeyHash.slice(0, 12)}… đang ở trạng thái ${receipt.statusLabel.toLowerCase()}.`,
        locales: [],
        context: receipt.candidateId,
      });
    }
  }
  return items;
}

export function formatSeoTimestamp(value) {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh" }).format(date);
}

export function shortHash(value) {
  if (typeof value !== "string" || !value) return "—";
  return value.length > 16 ? `${value.slice(0, 12)}…${value.slice(-4)}` : value;
}

export function candidateLocaleLabel(candidate, locale) {
  const entry = asRecord(candidate).locales?.find?.((item) => item.locale === locale);
  if (!entry) return `${locale} · thiếu`;
  return `${locale} · ${entry.validated ? "đạt" : entry.status || "nháp"}`;
}
