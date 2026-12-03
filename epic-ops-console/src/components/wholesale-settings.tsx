import { apiFetch } from "@/lib/api";
import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState, type ReactNode } from "react";

type Product = { id: number; name: string; sku: string };
type PriceRow = Product & { available: boolean; price_per_kg: number };
type DraftRow = Product & { available: boolean; price: string };
type PriceList = { email: string; items: PriceRow[]; revision: string };
type Customer = { email: string; name: string; item_count: number };
type CustomerPage = { items: Customer[]; total: number; page: number; per_page: number };

const endpoint = "/api/dashboard/wholesale/settings";
const issue = "Không thể tải hoặc lưu bảng giá. Vui lòng thử lại.";
const leaveMessage = "Bỏ thay đổi chưa lưu trong bảng giá này?";
const numberFormat = new Intl.NumberFormat("vi-VN");

class RequestError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(code === "invalid_email" ? "Nhập địa chỉ email hợp lệ." :
      code === "invalid_product" ? "Một sản phẩm vừa ngừng bán. Hãy đối chiếu với bảng đã lưu." : issue);
  }
}

async function request<T>(query: Record<string, string>, init?: RequestInit): Promise<T> {
  const response = await apiFetch(`${endpoint}?${new URLSearchParams(query)}`, init);
  const data = await response.json();
  if (!response.ok) throw new RequestError(response.status, data.code);
  return data;
}

function parsePrice(input: string) {
  const value = input.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(value)) return null;
  const number = Number(value.replaceAll(".", ""));
  return number >= 1 && number <= 1_000_000_000 ? number : null;
}

function toDraft(row: PriceRow): DraftRow {
  return { ...row, price: numberFormat.format(row.price_per_kg) };
}

function productName(product: Product) {
  return product.name || `#${product.id}`;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
  return <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="detail-backdrop" />
      <Dialog.Content ref={content} className="wholesale-modal card" aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.querySelector("input")?.focus();
        }}>
        <div className="wholesale-actions">
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close asChild><button className="quiet-button" type="button">Đóng</button></Dialog.Close>
        </div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function ProductPicker({ existing, onClose, onAdd }: {
  existing: Set<number>;
  onClose: () => void;
  onAdd: (products: Product[]) => void;
}) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Product[]>([]);
  const [selected, setSelected] = useState(new Map<number, Product>());
  const [status, setStatus] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const term = search.trim();
    if (term.length < 2) return;
    const timer = window.setTimeout(async () => {
      try {
        const data = await request<{ products: Product[] }>({ product_search: term }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setResults(data.products);
        setStatus(data.products.length ? "" : "Không tìm thấy sản phẩm.");
      } catch {
        if (!controller.signal.aborted) setStatus("Không thể tìm sản phẩm.");
      }
    }, 250);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [search, retry]);

  return <Modal title="Thêm sản phẩm" onClose={onClose}>
    <label htmlFor="wholesale-product-search">Tên sản phẩm hoặc SKU</label>
    <input id="wholesale-product-search" className="search-input" value={search} onChange={(event) => {
      setSearch(event.target.value);
      setResults([]);
      setStatus(event.target.value.trim().length >= 2 ? "Đang tìm sản phẩm…" : "");
    }} />
    {search.trim().length < 2 && <p>Nhập ít nhất 2 ký tự để tìm.</p>}
    {status && <p role="status">{status}</p>}
    {status === "Không thể tìm sản phẩm." && <button className="quiet-button" type="button" onClick={() => {
      setStatus("Đang tìm sản phẩm…");
      setRetry(retry + 1);
    }}>Thử lại</button>}
    <ul className="wholesale-results">
      {results.map((product) => <li key={product.id}><label>
        <input type="checkbox" disabled={existing.has(product.id)}
          checked={existing.has(product.id) || selected.has(product.id)} onChange={(event) => {
            const checked = event.target.checked;
            setSelected((current) => {
              const next = new Map(current);
              if (checked) next.set(product.id, product);
              else next.delete(product.id);
              return next;
            });
          }} />
        <span><strong>{productName(product)}</strong><small>{product.sku || "Chưa có SKU"}</small></span>
        {existing.has(product.id) && <small>Đã có trong bảng</small>}
      </label></li>)}
    </ul>
    <div className="wholesale-actions">
      <span>{selected.size} sản phẩm đã chọn</span>
      <button type="button" className="action-button" disabled={!selected.size}
        onClick={() => onAdd([...selected.values()])}>Thêm {selected.size || ""} sản phẩm</button>
    </div>
  </Modal>;
}

export function WholesaleSettingsPage() {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [customers, setCustomers] = useState<CustomerPage | null>(null);
  const [customerStatus, setCustomerStatus] = useState<"loading" | "error" | "ready">("loading");
  const [refresh, setRefresh] = useState(0);
  const [list, setList] = useState<PriceList | null>(null);
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [conflict, setConflict] = useState<PriceList | null>(null);
  const [dialog, setDialog] = useState<"email" | "products" | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [validate, setValidate] = useState(false);
  const [focusId, setFocusId] = useState<number | null>(null);
  const editor = useRef<HTMLElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);

  const base = new Map(list?.items.map((item) => [item.id, item.price_per_kg]));
  const dirty = Boolean(list && (base.size !== rows.length || rows.some((row) => base.get(row.id) !== parsePrice(row.price))));
  const customerName = customers?.items.find((item) => item.email === list?.email)?.name;

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const data = await request<CustomerPage>({ search: search.trim(), page: String(page) }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setCustomers(data);
        setCustomerStatus("ready");
      } catch {
        if (!controller.signal.aborted) setCustomerStatus("error");
      }
    }, 200);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [search, page, refresh]);

  useEffect(() => {
    if (!dirty && !busy) return;
    const currentUrl = window.location.href;
    const currentState = window.history.state;
    const confirmLeave = () => !busy && window.confirm(leaveMessage);
    const handleLeave = (event: Event) => {
      if (!confirmLeave()) event.preventDefault();
    };
    const handleUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const handleLink = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== "_self") || link.download || link.href === currentUrl) return;
      if (link.origin === window.location.origin) handleLeave(event);
    };
    const handleHistory = (event: PopStateEvent) => {
      if (window.location.href !== currentUrl && !confirmLeave()) {
        event.stopImmediatePropagation();
        window.history.pushState(currentState, "", currentUrl);
      }
    };
    window.addEventListener("epic-wholesale-leave", handleLeave);
    window.addEventListener("beforeunload", handleUnload);
    window.addEventListener("popstate", handleHistory, true);
    document.addEventListener("click", handleLink, true);
    return () => {
      window.removeEventListener("epic-wholesale-leave", handleLeave);
      window.removeEventListener("beforeunload", handleUnload);
      window.removeEventListener("popstate", handleHistory, true);
      document.removeEventListener("click", handleLink, true);
    };
  }, [dirty, busy]);

  useEffect(() => {
    if (focusId === null || dialog) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(`wholesale-price-${focusId}`)?.focus();
      setFocusId(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [dialog, focusId]);

  function refreshCustomers() {
    setCustomerStatus("loading");
    setRefresh((value) => value + 1);
  }

  function changePage(value: number) {
    setCustomerStatus("loading");
    setPage(value);
  }

  function acceptList(data: PriceList) {
    setList(data);
    setRows(data.items.map(toDraft));
    setConflict(null);
    setValidate(false);
  }

  async function openCustomer(address: string) {
    if (busy) return;
    const normalized = address.trim().toLowerCase();
    if (normalized === list?.email) {
      setDialog(null);
      return;
    }
    if (dirty && !window.confirm(leaveMessage)) return;
    setBusy(true);
    setMessage("");
    try {
      acceptList(await request<PriceList>({ email: normalized }));
      setDialog(null);
      window.requestAnimationFrame(() => editor.current?.focus());
    } catch (error) {
      setMessage(error instanceof RequestError ? error.message : issue);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!list || !dirty || busy || conflict) return;
    const prices = rows.map((row) => [row.id, parsePrice(row.price)] as const);
    const invalid = prices.find(([, price]) => price === null);
    setValidate(true);
    if (invalid) {
      document.getElementById(`wholesale-price-${invalid[0]}`)?.focus();
      return;
    }
    if (rows.length > 500) {
      setMessage("Mỗi bảng giá có thể chứa tối đa 500 sản phẩm.");
      return;
    }
    if (!rows.length && !window.confirm("Gỡ mặt hàng cuối cùng sẽ khiến khách mất quyền đặt hàng sỉ. Lưu thay đổi?")) return;
    setBusy(true);
    setMessage("");
    try {
      acceptList(await request<PriceList>({ email: list.email }, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expected_revision: list.revision, prices: Object.fromEntries(prices) }),
      }));
      setMessage("Đã lưu bảng giá.");
      refreshCustomers();
    } catch (error) {
      if (error instanceof RequestError && (error.status === 409 || error.code === "invalid_product")) {
        try {
          setConflict(await request<PriceList>({ email: list.email }));
          setMessage(error.status === 409 ? "Một quản trị viên khác vừa lưu bảng giá." : "Một sản phẩm vừa ngừng bán. Gỡ sản phẩm đó trước khi lưu lại.");
        } catch {
          setMessage("Không thể tải bảng giá vừa cập nhật. Thử lưu lại để đối chiếu.");
        }
      } else {
        setMessage(issue);
      }
    } finally {
      setBusy(false);
    }
  }

  const local = new Map(rows.map((row) => [row.id, row]));
  const remote = new Map(conflict?.items.map((row) => [row.id, row]));
  const ids = new Set([...local.keys(), ...remote.keys(), ...base.keys()]);
  function changedHere(id: number) {
    const row = local.get(id);
    return (row && parsePrice(row.price)) !== base.get(id);
  }

  function reconcile(keepLocal: boolean) {
    if (!conflict) return;
    const merged: DraftRow[] = [];
    for (const id of ids) {
      const draft = local.get(id);
      const saved = remote.get(id);
      const changedRemotely = saved?.price_per_kg !== base.get(id);
      if (changedHere(id) && (keepLocal || !changedRemotely)) {
        if (draft) merged.push(saved && !saved.available ? toDraft(saved) : draft);
      } else if (saved) {
        merged.push(toDraft(saved));
      }
    }
    setList(conflict);
    setRows(merged);
    setConflict(null);
    setMessage("");
  }

  function addProducts(products: Product[]) {
    const additions = products.filter((product) => !local.has(product.id));
    setRows([...rows, ...additions.map((product) => ({ ...product, available: true, price: "" }))]);
    setDialog(null);
    if (additions.length) setFocusId(additions[0].id);
  }

  return <div className="wholesale-workspace" data-open={Boolean(list)}>
    <section className="card wholesale-customers" aria-labelledby="wholesale-customers-heading">
      <div className="wholesale-actions">
        <h2 id="wholesale-customers-heading" tabIndex={-1} ref={listHeading}>Bảng giá khách sỉ</h2>
        <button className="action-button" type="button" disabled={busy} onClick={() => { setEmail(""); setMessage(""); setDialog("email"); }}>Tạo bảng giá</button>
      </div>
      <input className="search-input" type="search" aria-label="Tìm khách theo tên hoặc email" placeholder="Tìm theo tên hoặc email" value={search} onChange={(event) => {
        setCustomerStatus("loading");
        setSearch(event.target.value);
        setPage(1);
      }} />
      {customerStatus === "loading" && <p role="status">Đang tải bảng giá…</p>}
      {customerStatus === "error" && <p role="status">Không thể tải danh sách. <button className="quiet-button" type="button" onClick={refreshCustomers}>Thử lại</button></p>}
      {!list && message && dialog !== "email" && <p role="status">{message}</p>}
      {customerStatus === "ready" && customers && <>
        {customers.items.length ? <ul className="wholesale-customers-list">{customers.items.map((item) => <li key={item.email}>
          <button type="button" aria-current={item.email === list?.email || undefined} disabled={busy} onClick={() => void openCustomer(item.email)}>
            <span><strong>{item.name}</strong>{item.name !== item.email && <small>{item.email}</small>}</span>
            <small>{item.item_count} mặt hàng</small>
          </button>
        </li>)}</ul> : <p>{search.trim() ? "Không tìm thấy bảng giá." : "Chưa có bảng giá khách sỉ."}</p>}
        {customers.total > customers.per_page && <div className="wholesale-actions">
          <button className="quiet-button" disabled={customers.page <= 1} onClick={() => changePage(customers.page - 1)}>Trước</button>
          <span>Trang {customers.page} / {Math.ceil(customers.total / customers.per_page)}</span>
          <button className="quiet-button" disabled={customers.page * customers.per_page >= customers.total} onClick={() => changePage(customers.page + 1)}>Sau</button>
        </div>}
      </>}
    </section>

    {list && <section className="card wholesale-editor" tabIndex={-1} ref={editor} aria-label={list.email} aria-busy={busy}>
      <header className="wholesale-editor-heading">
        <button className="quiet-button wholesale-back" type="button" disabled={busy} onClick={() => {
          if (dirty && !window.confirm(leaveMessage)) return;
          setList(null);
          setConflict(null);
          setMessage("");
          window.requestAnimationFrame(() => listHeading.current?.focus());
        }}>Quay lại danh sách</button>
        <div className="wholesale-actions">
          <div><h2>{customerName || list.email}</h2>{customerName && customerName !== list.email && <small>{list.email}</small>}</div>
          <button className="action-button" type="button" disabled={busy || Boolean(conflict)} onClick={() => setDialog("products")}>Thêm sản phẩm</button>
        </div>
      </header>
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="wholesale-price-labels"><span>Sản phẩm</span><span>Giá trước VAT (đ/kg)</span></div>
        {!rows.length && <p className="wholesale-empty">Chưa có mặt hàng. Chọn “Thêm sản phẩm” để bắt đầu.</p>}
        <div className="wholesale-rows">
          {rows.map((row) => {
            const error = row.available && validate && parsePrice(row.price) === null;
            const id = `wholesale-price-${row.id}`;
            return <div className="wholesale-row" key={row.id}>
              <label htmlFor={id}><strong>{productName(row)}</strong><small>{row.sku || "Chưa có SKU"}</small>
                {!row.available && <small className="wholesale-warning">Đã ngừng bán</small>}
              </label>
              <div>
                <div className="wholesale-price">
                  <input id={id} className="search-input" aria-label={`Giá của ${productName(row)}`}
                    aria-invalid={error || undefined} aria-describedby={error ? `${id}-error` : undefined}
                    inputMode="numeric" disabled={busy || !row.available || Boolean(conflict)} value={row.price}
                    onChange={(event) => {
                      const price = event.target.value;
                      setRows((items) => items.map((item) => item.id === row.id ? { ...item, price } : item));
                    }}
                    onBlur={() => {
                      const price = parsePrice(row.price);
                      if (price !== null) setRows((items) => items.map((item) => item.id === row.id ? { ...item, price: numberFormat.format(price) } : item));
                    }} />
                  <span>đ/kg</span>
                </div>
                {error && <small className="wholesale-error" id={`${id}-error`}>Nhập giá nguyên từ 1 đến 1.000.000.000.</small>}
              </div>
              <button className="quiet-button" type="button" aria-label={`Gỡ ${productName(row)}`} disabled={busy || Boolean(conflict)}
                onClick={() => setRows(rows.filter((item) => item.id !== row.id))}>Gỡ</button>
            </div>;
          })}
        </div>
        {conflict && <section className="wholesale-conflict" aria-labelledby="wholesale-conflict-title">
          <h3 id="wholesale-conflict-title">Đối chiếu với bảng đang lưu</h3>
          <p>Thay đổi chỉ có ở một bên sẽ được giữ. Chọn cách xử lý các dòng được sửa ở cả hai bên.</p>
          <ul>{[...ids].map((id) => {
            const draft = local.get(id);
            const saved = remote.get(id);
            const product = draft ?? saved;
            if (!product || ((draft && parsePrice(draft.price)) === saved?.price_per_kg && saved?.available === draft?.available)) return null;
            return <li key={id}><strong>{productName(product)}</strong>
              <span>Bản nháp {draft ? `${draft.price || "Chưa nhập"} đ/kg` : "Đã gỡ"}</span>
              <span>Đang lưu {saved ? `${numberFormat.format(saved.price_per_kg)} đ/kg${saved.available ? "" : " (Đã ngừng bán)"}` : "Đã gỡ"}</span>
            </li>;
          })}</ul>
          <div className="wholesale-actions">
            <button type="button" className="quiet-button" onClick={() => reconcile(false)}>Ưu tiên giá đang lưu</button>
            <button type="button" className="action-button" onClick={() => reconcile(true)}>Ưu tiên bản nháp</button>
          </div>
        </section>}
        <footer className="wholesale-actions wholesale-save">
          <div><strong>{dirty ? "Có thay đổi chưa lưu" : list.items.length ? "Đã đồng bộ" : "Chưa có bảng giá đã lưu"}</strong>
            {message && dialog !== "email" && <small role="status">{message}</small>}</div>
          <button className="action-button" disabled={busy || !dirty || Boolean(conflict)}>{busy ? "Đang xử lý…" : "Lưu thay đổi"}</button>
        </footer>
      </form>
    </section>}
    {!list && <div className="card wholesale-placeholder"><p>Chọn khách để mở bảng giá.</p></div>}

    {dialog === "email" && <Modal title="Tạo bảng giá" onClose={() => { if (!busy) { setDialog(null); setMessage(""); } }}>
      <form className="wholesale-email-form" onSubmit={(event) => { event.preventDefault(); void openCustomer(email); }}>
        <label htmlFor="wholesale-email">Email của khách</label>
        <input id="wholesale-email" type="email" required className="search-input" value={email} disabled={busy}
          onChange={(event) => setEmail(event.target.value)} />
        {message && <p role="status">{message}</p>}
        <button className="action-button" disabled={busy}>{busy ? "Đang mở…" : "Mở bảng giá"}</button>
      </form>
    </Modal>}
    {dialog === "products" && <ProductPicker existing={new Set(local.keys())} onClose={() => setDialog(null)} onAdd={addProducts} />}
  </div>;
}
