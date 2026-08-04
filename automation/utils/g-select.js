/**
 * Driver for the g2g "select" widget.
 *
 * The same component powers the sell page (Type of service, Select brand) and
 * the Manage offer filters (service, brand). Its markup is always:
 *
 *   <div>                                    ← widget root (button's parent)
 *     <button class="g-btn-select">Label expand_more</button>
 *     <div class="relative-position">
 *       <div class="g-shadow q-card absolute-top">        ← panel
 *         [ <input placeholder="Type to filter"> ]        ← only on some levels
 *         [ <div class="q-item">◂ Parent</div> ]          ← back-header on sub-levels
 *         <div class="q-virtual-scroll__content">
 *           <div class="q-item"><div class="q-item__section--main">Row</div></div>
 *
 * Rows are matched on .q-item__section--main only: the row's full innerText also
 * contains the material-icon ligature ("navigate_next"), and the Manage offer
 * filter appends a count — "Game Accounts (44)" — which is stripped before
 * comparing. Scoping to .q-virtual-scroll__content skips the back-header.
 */

const PANEL_SELECTOR = ".g-shadow.q-card";
const ROW_SELECTOR = ".q-virtual-scroll__content > .q-item";
const FILTER_SELECTOR = 'input[placeholder="Type to filter"]';

/** Normalise a row label: drop the trailing "(12)" count and collapse spaces. */
export function normalizeLabel(text) {
    return (text ?? "")
        .replace(/\s*\(\d[\d,]*\)\s*$/, "")
        .replace(/\s+/g, " ")
        .trim();
}

/** The dropdown panel belonging to a trigger button. */
export function panelOf(trigger) {
    return trigger.locator("xpath=..").locator(PANEL_SELECTOR).first();
}

/** Current value shown on the trigger, without the trailing chevron ligature. */
export async function readLabel(trigger) {
    const raw = await trigger.innerText().catch(() => "");
    return raw
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !/^(expand_more|expand_less|arrow_drop_down)$/.test(line))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
}

/** True when the dropdown panel is open. */
export async function isOpen(trigger) {
    return (await panelOf(trigger).count()) > 0 && (await panelOf(trigger).isVisible().catch(() => false));
}

/** Open the dropdown (no-op when already open). */
export async function openPanel(page, trigger, { timeout = 10000 } = {}) {
    if (await isOpen(trigger)) return true;
    await trigger.scrollIntoViewIfNeeded().catch(() => {});
    await trigger.click();
    try {
        await panelOf(trigger).waitFor({ state: "visible", timeout });
        await page.waitForTimeout(300);
        return true;
    } catch {
        return false;
    }
}

/** Close the dropdown if it is open. */
export async function closePanel(page, trigger) {
    if (await isOpen(trigger)) {
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(300);
    }
}

/** Labels of every row currently rendered in the open panel. */
export async function optionLabels(trigger) {
    const rows = panelOf(trigger).locator(ROW_SELECTOR);
    const out = [];
    for (let i = 0; i < (await rows.count()); i++) {
        out.push(normalizeLabel(await rowText(rows.nth(i))));
    }
    return out;
}

async function rowText(row) {
    return (await row.locator(".q-item__section--main").first().innerText().catch(() => "")) ?? "";
}

/**
 * Click one row in the open panel.
 *
 * @param {{filter?: boolean, fuzzy?: boolean, settleMs?: number}} [opts]
 *        filter — type the label into the panel's "Type to filter" box first
 *        fuzzy  — fall back to a substring match when nothing matches exactly
 */
export async function clickOption(page, trigger, label, opts = {}) {
    const { filter = false, fuzzy = true, settleMs = 8000, timeout = 25000 } = opts;
    const panel = panelOf(trigger);
    const wanted = normalizeLabel(label).toLowerCase();
    const deadline = Date.now() + timeout;

    if (filter) {
        const input = panel.locator(FILTER_SELECTOR).first();
        if ((await input.count()) > 0) {
            await input.fill(label);
            // Results are fetched server-side and the list re-renders as they
            // arrive — wait for it to stop changing, not just for a first match,
            // or the row goes stale mid-click.
            await waitForStableMatch(page, trigger, wanted, { fuzzy, timeout: settleMs });
        }
    }

    const rows = panel.locator(ROW_SELECTOR);
    const scroller = panel.locator(".q-virtual-scroll").first();

    while (Date.now() < deadline) {
        const found = await findRow(rows, wanted, fuzzy);
        if (found !== -1) {
            if (await clickRowAt(page, rows, found)) return true;
            // Row moved under us — re-read the list and try again.
            await page.waitForTimeout(400);
            continue;
        }

        // Long lists are virtual-scrolled — page down and look again.
        const scrolled = await scroller
            .evaluate((el) => {
                const before = el.scrollTop;
                el.scrollTop += Math.max(el.clientHeight * 0.8, 100);
                return el.scrollTop !== before;
            })
            .catch(() => false);
        if (!scrolled) return false;
        await page.waitForTimeout(250);
    }

    return false;
}

async function findRow(rows, wanted, fuzzy) {
    const labels = await labelsOf(rows);
    const exact = labels.indexOf(wanted);
    if (exact !== -1) return exact;
    if (!fuzzy) return -1;
    return labels.findIndex((l) => l.includes(wanted) || wanted.includes(l));
}

/**
 * Click one row, tolerating the re-render that can detach it mid-click: the
 * retry forces the click, since a list that keeps repainting never satisfies
 * Playwright's stability check.
 */
async function clickRowAt(page, rows, index, attempts = 2) {
    for (let i = 0; i < attempts; i++) {
        const row = rows.nth(index);
        try {
            await row.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
            await row.click({ timeout: 5000, force: i > 0 });
            return true;
        } catch {
            await page.waitForTimeout(300);
        }
    }
    return false;
}

/**
 * Wait until a matching row exists *and* the rendered list has stopped changing
 * between polls, so the click lands on a row that will still be there.
 */
async function waitForStableMatch(page, trigger, wanted, { fuzzy, timeout }) {
    const rows = panelOf(trigger).locator(ROW_SELECTOR);
    const deadline = Date.now() + timeout;
    let previous = null;

    while (Date.now() < deadline) {
        const snapshot = (await labelsOf(rows)).join("|");
        const matched = snapshot === previous && (await findRow(rows, wanted, fuzzy)) !== -1;
        if (matched) return true;
        previous = snapshot;
        await page.waitForTimeout(400);
    }
    return false;
}

async function labelsOf(rows) {
    const count = await rows.count();
    const out = [];
    for (let i = 0; i < count; i++) {
        out.push(normalizeLabel(await rowText(rows.nth(i))).toLowerCase());
    }
    return out;
}

/**
 * Open the dropdown and walk a drill-down path, e.g.
 * ['Digital Products', 'Gaming', 'Game Accounts'].
 *
 * @returns {Promise<boolean>} true when every level was clicked
 */
export async function pick(page, trigger, path, opts = {}) {
    const { filter = false, stepDelay = 700, closeTimeout = 5000 } = opts;

    if (!(await openPanel(page, trigger))) return false;

    for (const label of path) {
        const clicked = await clickOption(page, trigger, label, { ...opts, filter });
        if (!clicked) {
            await closePanel(page, trigger);
            return false;
        }
        await page.waitForTimeout(stepDelay);
    }

    // Picking a leaf closes the panel.
    await panelOf(trigger)
        .waitFor({ state: "detached", timeout: closeTimeout })
        .catch(() => {});
    return true;
}
