import { apiFetch } from "@/lib/api";

import { useState } from "react";

type Product = { id: number; name: string; sku: string };
type PriceRow = Product & { available: boolean; price_per_kg: number };
type PriceList = { email: string; items: PriceRow[]; revision: string };

const endpoint = "/api/dashboard/wholesale/settings";

async function request<T>(query: Record<string, string>, init?: RequestInit): Promise<T> {
  const response = await apiFetch(`${endpoint}?${new URLSearchParams(query)}`, init);
  const data = await response.json();
  if (!response.ok) throw new Error(response.status === 409
    ? "Bảng giá đã thay đổi. Hãy mở lại trước khi lưu."
    : data.error || "Không thể xử lý bảng giá.");
  return data;
}

export function WholesaleSettingsPage() {
  const [email, setEmail] = useState("");
  const [list, setList] = useState<PriceList | null>(null);
  const [search, setSearch] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể xử lý bảng giá.");
    } finally {
      setBusy(false);
    }
  }

  function updateItems(items: PriceRow[]) {
    setList((current) => current && { ...current, items });
  }

  return <>
    <div className="page-heading"><h1>Bảng giá khách sỉ</h1></div>
    {message && <p role="status">{message}</p>}
    <form className="card section-card" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        const data = await request<PriceList>({ email });
        setList(data);
        setProducts([]);
      });
    }}>
      <label htmlFor="wholesale-email">Email đăng nhập của khách</label>
      <input id="wholesale-email" type="email" required className="search-input" value={email}
        disabled={busy} onChange={(event) => setEmail(event.target.value)} />
      <button className="action-button" disabled={busy}>Mở bảng giá</button>
    </form>

    {list && <section className="card section-card">
      <h2>{list.email}</h2>
      <form onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          const data = await request<{ products: Product[] }>({ product_search: search.trim() });
          setProducts(data.products);
          if (!data.products.length) setMessage("Không tìm thấy sản phẩm.");
        });
      }}>
        <label htmlFor="wholesale-product">Tên sản phẩm</label>
        <input id="wholesale-product" minLength={2} required className="search-input" value={search}
          disabled={busy} onChange={(event) => setSearch(event.target.value)} />
        <button disabled={busy}>Tìm sản phẩm</button>
      </form>
      <ul>{products.map((product) => <li key={product.id}>
        {product.name}{product.sku && ` · ${product.sku}`}{" "}
        <button type="button" disabled={busy || list.items.some((item) => item.id === product.id)}
          onClick={() => updateItems([...list.items, { ...product, available: true, price_per_kg: 0 }])}>Thêm</button>
      </li>)}</ul>

      <form onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          const data = await request<PriceList>({ email: list.email }, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              expected_revision: list.revision,
              prices: Object.fromEntries(list.items.map((item) => [item.id, item.price_per_kg])),
            }),
          });
          setList(data);
          setMessage("Đã lưu bảng giá.");
        });
      }}>
        {list.items.length === 0 && <p>Chưa có mặt hàng được gán.</p>}
        {list.items.map((item) => <div className="alert-row" key={item.id}>
          <label htmlFor={`wholesale-price-${item.id}`}>
            {item.name || `#${item.id}`} {!item.available && "(Đã ngừng bán)"} · đ/kg
          </label>
          <input id={`wholesale-price-${item.id}`} type="number" min={1} max={1_000_000_000} step={1}
            required className="search-input" disabled={busy || !item.available} value={item.price_per_kg || ""}
            onChange={(event) => updateItems(list.items.map((row) => row.id === item.id
              ? { ...row, price_per_kg: Number(event.target.value) } : row))} />
          <button type="button" disabled={busy}
            onClick={() => updateItems(list.items.filter((row) => row.id !== item.id))}>Gỡ</button>
        </div>)}
        <button className="action-button" disabled={busy}>Lưu bảng giá</button>
      </form>
    </section>}
  </>;
}
