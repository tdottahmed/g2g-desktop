/**
 * Driver for the g2g "Manage offer" page (/offers/list).
 *
 * The page is filter-driven: service (always "Gaming / Game Accounts" here) and
 * brand. Both filters live in the URL —
 *
 *   /offers/list?cat_id=<game accounts>&brand_id=<game>&status=live&page=2
 *
 * so the normal path is to navigate straight to a filtered URL instead of
 * driving two dropdowns on every round. The dropdowns are still used as a
 * fallback: when a game has no id in GAME_BRAND_IDS, or when g2g stops honouring
 * the query string, the filters are applied through the UI and the resulting
 * brand id is read back off the URL and cached for the rest of the run.
 */

import { GAME_ACCOUNTS_CAT_ID, GAME_BRAND_IDS, GAME_BRANDS } from "../templates/games.js";
import { pick, readLabel } from "./g-select.js";
import { isOnLoginPage, waitForSessionReady } from "./browser.js";

/** Drill-down path of the service filter, as shown in the dropdown. */
export const SERVICE_FILTER_PATH = ["Digital Products", "Gaming", "Game Accounts"];
const SERVICE_LABEL_RE = /game accounts/i;

/** brand slug → brand_id, seeded from games.js and filled in as we resolve more. */
const brandIdCache = new Map(Object.entries(GAME_BRAND_IDS));

/** Build a filtered Manage offer URL. */
export function buildListUrl(baseUrl, { brandId = null, status = "live", pageNum = 1 } = {}) {
    const url = new URL("/offers/list", baseUrl);
    url.searchParams.set("cat_id", GAME_ACCOUNTS_CAT_ID);
    if (brandId) url.searchParams.set("brand_id", brandId);
    url.searchParams.set("status", status);
    if (pageNum > 1) url.searchParams.set("page", String(pageNum));
    return url.toString();
}

export function brandIdFor(game) {
    return game ? brandIdCache.get(game) ?? null : null;
}

export function brandNameFor(game) {
    return GAME_BRANDS[game] ?? game;
}

/**
 * Open the Manage offer list, filtered to Game Accounts (and one game, if given).
 *
 * @param {import('playwright').Page} page
 * @param {{baseUrl: string, game?: string|null, status?: string, pageNum?: number}} opts
 * @returns {Promise<{ok: boolean, total: number, rowCount: number}>}
 *          total — offers matching the filter (0 when the list is empty)
 */
export async function openOffersList(page, opts) {
    const { baseUrl, game = null, status = "live", pageNum = 1, attempts = 3 } = opts;
    const brandId = brandIdFor(game);
    const url = buildListUrl(baseUrl, { brandId, status, pageNum });

    let ready = false;

    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            await page.goto(url, { waitUntil: "load", timeout: 45000 });
        } catch (err) {
            console.log(`    ⚠️   Navigation error: ${err.message}`);
            if (attempt === attempts) return { ok: false, total: 0, rowCount: 0 };
            continue;
        }

        // g2g can bounce a protected route to /login while its token bootstrap
        // is still in flight. Give the session a moment and load it again
        // instead of burning the full list-ready timeout on a login screen.
        if (await isOnLoginPage(page)) {
            console.log(`    ⏳  Login screen on attempt ${attempt}/${attempts} — waiting for the session to settle`);
            await page.waitForTimeout(3000 * attempt);
            await waitForSessionReady(page, { timeout: 10000, extraMs: 1000 });
            continue;
        }

        if (await waitForListReady(page)) { ready = true; break; }

        console.log(`    ⚠️   Offer list did not finish loading (attempt ${attempt}/${attempts})`);
        await page.waitForTimeout(2000 * attempt);
    }

    if (!ready) {
        if (await isOnLoginPage(page)) {
            console.log("    ❌  Still on the login screen — the saved session is no longer valid.");
            console.log("        Re-run the login for this account, then try again.");
        }
        return { ok: false, total: 0, rowCount: 0 };
    }

    // The query string normally applies both filters. Verify, and repair via the
    // dropdowns if g2g ignored it.
    if (!(await ensureFilters(page, { game, applied: Boolean(brandId) }))) {
        return { ok: false, total: 0, rowCount: 0 };
    }

    const total = await readTotal(page);
    const rowCount = await page.locator(".q-table tbody tr").count();
    return { ok: true, total, rowCount };
}

/** Wait for either the "Showing x-y of N" line or the empty-state placeholder. */
async function waitForListReady(page, timeout = 30000) {
    try {
        await page.waitForFunction(
            () => {
                const body = document.body?.innerText ?? "";
                return /Showing\s+\d+(-\d+)?\s+of\s+\d+/.test(body) || /No offer found/i.test(body);
            },
            undefined,
            { timeout }
        );
        return true;
    } catch {
        return false;
    }
}

/** Offers matching the current filter, read from "Showing 1-20 of 44". */
export async function readTotal(page) {
    const total = await page.evaluate(() => {
        const m = (document.body?.innerText ?? "").match(/Showing\s+\d+(?:-\d+)?\s+of\s+(\d+)/);
        return m ? parseInt(m[1], 10) : null;
    });
    // No "Showing" line means the empty-state placeholder is up instead.
    return total ?? 0;
}

// ─── Filters ──────────────────────────────────────────────────────────────────

/** The filter bar's dropdown triggers, scoped away from the site header. */
function filterTriggers(page) {
    const card = page.locator(".q-page, main").first();
    return {
        service: card.locator("button").filter({ hasText: /All services|Game Accounts|Gaming \// }).first(),
        brand: card.locator("button").filter({ hasText: /All brands|Please select/ }).first(),
    };
}

/**
 * Confirm the service (and brand) filters are applied; drive the dropdowns if not.
 * @param {{game: string|null, applied: boolean}} opts applied — brand_id was in the URL
 */
export async function ensureFilters(page, { game = null, applied = false } = {}) {
    const { service } = filterTriggers(page);

    // The filter bar can render a moment after the table — give it a chance to
    // show the URL-applied value before falling back to clicking.
    const serviceLabel = await waitForServiceLabel(page, service);
    if (!SERVICE_LABEL_RE.test(serviceLabel)) {
        console.log("    🔧  Service filter not applied by URL — using the dropdown");
        const ok = await pick(page, service, SERVICE_FILTER_PATH);
        if (!ok) {
            console.log("    ❌  Could not set the 'Gaming / Game Accounts' filter");
            return false;
        }
        await waitForListReady(page);
    }

    if (game && !applied) {
        const resolved = await applyBrandFilter(page, game);
        if (!resolved) return false;
    }

    return true;
}

/** Poll the service filter's label until it settles (or the wait runs out). */
async function waitForServiceLabel(page, service, timeout = 8000) {
    const deadline = Date.now() + timeout;
    let label = "";
    while (Date.now() < deadline) {
        label = await readLabel(service).catch(() => "");
        if (SERVICE_LABEL_RE.test(label)) return label;
        await page.waitForTimeout(500);
    }
    return label;
}

/**
 * Pick a brand in the filter dropdown, then cache the brand_id the URL reveals so
 * later rounds can skip the dropdown entirely.
 */
export async function applyBrandFilter(page, game) {
    const brandName = brandNameFor(game);
    const { brand } = filterTriggers(page);

    if ((await brand.count()) === 0) {
        console.log(`    ⚠️   No brand filter on the page — nothing listed for ${brandName}?`);
        return true; // an empty list has no brand dropdown; total will read 0
    }

    console.log(`    🎮  Filtering by brand: ${brandName}`);
    if (!(await pick(page, brand, [brandName], { filter: true }))) {
        console.log(`    ❌  Brand "${brandName}" not offered in the filter list`);
        return false;
    }

    await waitForListReady(page);

    const brandId = new URL(page.url()).searchParams.get("brand_id");
    if (brandId && !brandIdCache.has(game)) {
        brandIdCache.set(game, brandId);
        console.log(`    💡  Cached brand id for ${game}: ${brandId}`);
    }
    return true;
}

// ─── Rows ─────────────────────────────────────────────────────────────────────

export async function waitForTableRows(page, timeout = 15000) {
    try {
        await page.waitForSelector(".q-table tbody tr", { state: "attached", timeout });
        return true;
    } catch {
        return false;
    }
}

/**
 * Read every visible row in one pass — one evaluate call instead of a locator
 * round-trip per cell, which matters on 20-row pages walked hundreds of times.
 *
 * @returns {Promise<Array<{index: number, title: string, offerNo: string, brand: string, price: number|null}>>}
 */
export async function getVisibleRows(page) {
    return page.evaluate(() => {
        const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim();
        return [...document.querySelectorAll(".q-table tbody tr")].map((tr, index) => {
            const titleCell = tr.querySelector("td:nth-child(2)");
            const subs = [...(titleCell?.querySelectorAll(".text-secondary.text-body2") ?? [])].map((e) =>
                clean(e.textContent)
            );
            const priceText = clean(tr.querySelector("td:nth-child(5)")?.textContent);
            const price = parseFloat(priceText.replace(/[^\d.]/g, ""));
            return {
                index,
                title: clean(titleCell?.querySelector(".text-body1 span")?.textContent),
                offerNo: subs.find((s) => s.startsWith("#")) ?? "",
                brand: subs.find((s) => !s.startsWith("#")) ?? "",
                price: Number.isNaN(price) ? null : price,
            };
        });
    });
}

/** Tick the header checkbox (selects every row on the current page). */
export async function selectAllOnPage(page) {
    const checkbox = page.locator(".q-table thead [role='checkbox'], .q-table thead .q-checkbox").first();
    try {
        await checkbox.waitFor({ state: "visible", timeout: 10000 });
        if ((await checkbox.getAttribute("aria-checked")) !== "true") {
            await checkbox.click({ force: true });
        }
        await page.waitForTimeout(300);
        return true;
    } catch (err) {
        console.log(`    ❌  Select-all failed: ${err.message}`);
        return false;
    }
}

/** Tick specific rows by their index in the current page. */
export async function selectRows(page, indexes) {
    const rows = page.locator(".q-table tbody tr");
    let selected = 0;

    for (const i of indexes) {
        const checkbox = rows.nth(i).locator("td [role='checkbox'], td .q-checkbox").first();
        try {
            if ((await checkbox.count()) === 0) continue;
            if ((await checkbox.getAttribute("aria-checked")) !== "true") {
                await checkbox.click({ force: true });
            }
            selected++;
            await page.waitForTimeout(80);
        } catch (err) {
            console.log(`    ⚠️   Could not select row ${i}: ${err.message}`);
        }
    }

    return selected;
}

// ─── Delete ───────────────────────────────────────────────────────────────────

const DELETE_SELECTORS = [
    "button.text-negative",
    "button:has(.material-icons:text('delete'))",
    "button:has-text('Delete')",
].join(", ");

/**
 * Delete the currently selected rows.
 *
 * The confirm dialog states the exact count ("remove the 20 selected offers"),
 * which is more reliable than counting ticked checkboxes — it is returned so the
 * caller can report real numbers.
 *
 * @returns {Promise<{ok: boolean, count: number|null}>}
 */
export async function deleteSelected(page) {
    try {
        await page.waitForSelector(DELETE_SELECTORS, { state: "visible", timeout: 12000 });
        const btn = page.locator(DELETE_SELECTORS).first();
        await btn.scrollIntoViewIfNeeded();
        await btn.click({ force: true });
    } catch (err) {
        console.log(`    ❌  Delete button error: ${err.message}`);
        return { ok: false, count: null };
    }

    const dialog = page.locator(".q-dialog__inner .q-card").first();
    try {
        await dialog.waitFor({ state: "visible", timeout: 12000 });
    } catch (err) {
        console.log(`    ❌  Confirm dialog did not open: ${err.message}`);
        return { ok: false, count: null };
    }

    const text = await dialog.innerText().catch(() => "");
    const m = text.match(/remove\s+the\s+(\d+)\s+selected/i);
    const count = m ? parseInt(m[1], 10) : null;

    const confirm = dialog.locator("button:has-text('Confirm')").first();
    if ((await confirm.count()) === 0) {
        console.log("    ❌  Confirm button missing from the dialog");
        await page.keyboard.press("Escape").catch(() => {});
        return { ok: false, count };
    }

    await confirm.click({ force: true });
    await dialog.waitFor({ state: "hidden", timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1200);
    return { ok: true, count };
}

/** Cancel an open confirm dialog (used by dry runs). */
export async function dismissDialog(page) {
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(300);
}
