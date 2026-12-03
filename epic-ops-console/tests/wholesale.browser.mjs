import assert from "node:assert/strict";

export async function checkWholesale(page, origin) {
  const arabica = { id: 42, name: "Arabica", sku: "ARA-01", available: true, price_per_kg: 400000 };
  const hidden = { id: 43, name: "Blend cũ", sku: "OLD-01", available: false, price_per_kg: 250000 };
  const robusta = { id: 44, name: "Robusta", sku: "ROB-01" };
  const blend = { id: 45, name: "Blend", sku: "BLE-01" };
  const email = "leduybao1410@gmail.com";
  const newEmail = "new-wholesale@example.com";
  const lists = new Map([[email, { email, items: [arabica, hidden], revision: "first" }]]);
  let reject = false;

  await page.route("**/stub-api/wholesale/settings?**", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const address = query.get("email");
    const list = lists.get(address) ?? { email: address, items: [], revision: "empty" };
    const term = query.get("product_search");
    if (route.request().method() === "PATCH") {
      if (reject) {
        reject = false;
        return route.abort();
      }
      const body = route.request().postDataJSON();
      if (body.expected_revision !== list.revision) return route.fulfill({ status: 409, json: { code: "revision_conflict" } });
      const json = { email: address, items: Object.entries(body.prices).map(([id, price]) => ({
        ...[arabica, hidden, robusta, blend].find((row) => row.id === Number(id)), available: true, price_per_kg: price,
      })), revision: list.revision + "-saved" };
      lists.set(address, json);
      return route.fulfill({ json });
    }
    if (term) {
      const products = [arabica, robusta, blend].filter((row) => `${row.name} ${row.sku}`.toLowerCase().includes(term.toLowerCase()));
      return route.fulfill({ json: { products } });
    }
    if (address) return route.fulfill({ json: list });
    const items = [...lists.values()].filter((row) => row.items.length).map((row) => ({
      email: row.email, name: row.email === email ? "Lê Duy Bảo" : row.email, item_count: row.items.length,
    })).filter((row) => `${row.name} ${row.email}`.includes(query.get("search") ?? ""));
    return route.fulfill({ json: { items, page: 1, per_page: 20, total: items.length } });
  });

  await page.goto(`${origin}/ops/wholesale-orders?view=wholesale-settings`);
  const customers = page.getByRole("region", { name: "Bảng giá khách sỉ" });
  await customers.getByRole("searchbox").fill("Lê Duy");
  await customers.getByRole("button", { name: /Lê Duy Bảo/ }).click();
  const arabicaInput = page.getByRole("textbox", { name: "Giá của Arabica" });
  await arabicaInput.waitFor();
  assert.equal(await arabicaInput.inputValue(), "400.000");
  assert.equal(await page.getByRole("textbox", { name: "Giá của Blend cũ" }).isDisabled(), true);
  await page.getByRole("button", { name: "Thêm sản phẩm", exact: true }).click();
  await page.getByLabel("Tên sản phẩm hoặc SKU").fill("ARA-01");
  const duplicate = page.getByRole("checkbox", { name: /Arabica/ });
  await duplicate.waitFor();
  assert.equal(await duplicate.isDisabled(), true);
  assert.equal(await duplicate.isChecked(), true);
  await page.getByRole("button", { name: "Đóng", exact: true }).click();

  await customers.getByRole("button", { name: "Tạo bảng giá" }).click();
  await page.getByLabel("Email của khách").fill(newEmail);
  await page.getByRole("button", { name: "Mở bảng giá" }).click();
  await page.getByRole("button", { name: "Thêm sản phẩm", exact: true }).click();
  const productSearch = page.getByLabel("Tên sản phẩm hoặc SKU");
  await productSearch.fill("ROB-01");
  await page.getByRole("checkbox", { name: /Robusta/ }).check();
  await productSearch.fill("BLE-01");
  await page.getByRole("checkbox", { name: /Blend/ }).check();
  await page.getByRole("button", { name: "Thêm 2 sản phẩm" }).click();
  const robustaInput = page.getByRole("textbox", { name: "Giá của Robusta" });
  const blendInput = page.getByRole("textbox", { name: "Giá của Blend", exact: true });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Giá của Robusta");
  const save = page.getByRole("button", { name: "Lưu thay đổi" });
  await robustaInput.fill("1.00");
  await save.click();
  assert.equal(await robustaInput.getAttribute("aria-invalid"), "true");
  assert.equal(await blendInput.getAttribute("aria-invalid"), "true");
  await robustaInput.fill("320000");
  await blendInput.fill("300.000");
  await page.getByText("Giá trước VAT (đ/kg)").click();
  assert.equal(await robustaInput.inputValue(), "320.000");

  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("tab", { name: "Đơn bán sỉ" }).click();
  assert.equal(await blendInput.inputValue(), "300.000");
  page.once("dialog", (dialog) => dialog.dismiss());
  await customers.getByRole("button", { name: /Lê Duy Bảo/ }).click();
  assert.equal(await blendInput.inputValue(), "300.000");
  reject = true;
  await save.click();
  await page.getByText("Không thể tải hoặc lưu bảng giá. Vui lòng thử lại.").waitFor();
  assert.equal(await robustaInput.inputValue(), "320.000");
  await save.click();
  await page.getByText("Đã lưu bảng giá.").waitFor();
  assert.equal(lists.get(newEmail).items.length, 2);
  assert.equal(lists.get(newEmail).items[0].price_per_kg, 320000);

  await robustaInput.fill("350000");
  const current = lists.get(newEmail);
  lists.set(newEmail, { ...current, revision: "other-admin", items: current.items.map((row) => ({
    ...row, price_per_kg: row.id === robusta.id ? 330000 : 310000,
  })) });
  await save.click();
  await page.getByRole("heading", { name: "Đối chiếu với bảng đang lưu" }).waitFor();
  await page.getByText("Đang lưu 330.000 đ/kg").waitFor();
  await page.getByRole("button", { name: "Ưu tiên bản nháp" }).click();
  assert.equal(await robustaInput.inputValue(), "350.000");
  assert.equal(await blendInput.inputValue(), "310.000");
  await save.click();
  await page.getByText("Đã lưu bảng giá.").waitFor();

  await page.setViewportSize({ width: 390, height: 750 });
  assert.equal(await customers.isVisible(), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole("button", { name: "Quay lại danh sách" }).click();
  assert.equal(await customers.isVisible(), true);
  await customers.getByRole("searchbox").fill(newEmail);
  await customers.getByRole("button", { name: /new-wholesale@example.com/ }).click();
  await page.getByRole("button", { name: "Gỡ Robusta" }).click();
  await page.getByRole("button", { name: "Gỡ Blend", exact: true }).click();
  page.once("dialog", (dialog) => dialog.dismiss());
  await save.click();
  assert.equal(lists.get(newEmail).items.length, 2);
  page.once("dialog", (dialog) => dialog.accept());
  await save.click();
  await page.getByText("Đã lưu bảng giá.").waitFor();
  assert.equal(lists.get(newEmail).items.length, 0);
}
