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
 *
 * Every wait here is a poll on real page state (spinner gone, list stopped
 * changing, label updated) rather than a fixed sleep: on a slow connection the
 * brand list arrives seconds after the panel opens, and on a fast one the code
 * moves on immediately.
 */

const PANEL_SELECTOR = ".g-shadow.q-card";
const ROW_SELECTOR = ".q-virtual-scroll__content > .q-item";
const FILTER_SELECTOR = 'input[placeholder="Type to filter"]';
const BUSY_SELECTOR = ".q-spinner, .q-inner-loading, .q-linear-progress";

/** Number of identical polls before the rendered list counts as settled. */
const STABLE_POLLS = 2;
const POLL_MS = 250;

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

/**
 * Poll the trigger until its label contains `expected`.
 * Lets callers move to the next step the moment a pick has stuck, instead of
 * sleeping a guessed amount of time.
 */
export async function waitForLabel(page, trigger, expected, { timeout = 15000 } = {}) {
    const wanted = normalizeLabel(expected).toLowerCase();
    const deadline = Date.now() + timeout;
    let label = "";

    while (Date.now() < deadline) {
        label = (await readLabel(trigger).catch(() => "")).toLowerCase();
        if (label && (label.includes(wanted) || wanted.includes(label))) return true;
        await page.waitForTimeout(POLL_MS);
    }
    return false;
}

/** True when the dropdown panel is open. */
export async function isOpen(trigger) {
    return (await panelOf(trigger).count()) > 0 && (await panelOf(trigger).isVisible().catch(() => false));
}

/** True while the panel is still fetching (Quasar spinner / progress bar). */
async function isBusy(trigger) {
    // Visibility, not presence: Quasar keeps some of these nodes in the DOM
    // permanently, and treating those as "loading" would stall every wait.
    const indicator = panelOf(trigger).locator(BUSY_SELECTOR).first();
    if ((await indicator.count().catch(() => 0)) === 0) return false;
    return await indicator.isVisible().catch(() => false);
}

/**
 * Wait until an open panel has something to work with: its filter box, or at
 * least one rendered row, and no spinner running.
 */
async function waitForPanelReady(page, trigger, { timeout = 15000 } = {}) {
    const panel = panelOf(trigger);
    const deadline = Date.now() + timeout;

    while (Date.now() < deadline) {
        const busy = await isBusy(trigger);
        if (!busy) {
            const hasInput = (await panel.locator(FILTER_SELECTOR).count().catch(() => 0)) > 0;
            const hasRows = (await panel.locator(ROW_SELECTOR).count().catch(() => 0)) > 0;
            if (hasInput || hasRows) return true;
        }
        await page.waitForTimeout(POLL_MS);
    }
    return false;
}

/** Open the dropdown (no-op when already open). */
export async function openPanel(page, trigger, { timeout = 15000 } = {}) {
    if (await isOpen(trigger)) {
        await waitForPanelReady(page, trigger, { timeout });
        return true;
    }
    await trigger.scrollIntoViewIfNeeded().catch(() => {});
    await trigger.click();
    try {
        await panelOf(trigger).waitFor({ state: "visible", timeout });
        // The panel paints before its options arrive — hold until it has content.
        await waitForPanelReady(page, trigger, { timeout });
        return true;
    } catch {
        return false;
    }
}

/** Close the dropdown if it is open. */
export async function closePanel(page, trigger) {
    if (await isOpen(trigger)) {
        await page.keyboard.press("Escape").catch(() => {});
        await panelOf(trigger)
            .waitFor({ state: "detached", timeout: 3000 })
            .catch(() => {});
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
    const { filter = false, fuzzy = true, settleMs = 12000, timeout = 25000 } = opts;
    const panel = panelOf(trigger);
    const wanted = normalizeLabel(label).toLowerCase();
    const deadline = Date.now() + timeout;

    if (filter) {
        // Results are fetched server-side as you type, so the list re-renders
        // once (or several times) after the keystrokes. Type, wait for the
        // fetch to land, and retype once if nothing ever showed up — a dropped
        // request on a slow line otherwise leaves the list empty for good.
        const input = panel.locator(FILTER_SELECTOR).first();
        const ready = await input
            .waitFor({ state: "visible", timeout: Math.min(settleMs, 10000) })
            .then(() => true)
            .catch(() => false);

        if (ready) {
            for (let attempt = 0; attempt < 2; attempt++) {
                await input.fill("").catch(() => {});
                await input.fill(label).catch(() => {});
                const outcome = await waitForResults(page, trigger, wanted, {
                    fuzzy,
                    timeout: settleMs,
                });
                if (outcome === "match") break;
                if (outcome === "absent" && attempt > 0) {
                    // The list loaded, settled, and simply does not offer it.
                    return false;
                }
                if (Date.now() >= deadline) return false;
            }
        }
    } else {
        // Drill-down levels have no filter box — just wait for the rows.
        await waitForResults(page, trigger, wanted, { fuzzy, timeout: settleMs });
    }

    const rows = panel.locator(ROW_SELECTOR);
    const scroller = panel.locator(".q-virtual-scroll").first();
    let lastSnapshot = null;
    let sweeps = 0;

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

        if (scrolled) {
            await page.waitForTimeout(POLL_MS);
            continue;
        }

        // Bottom of the list (or nothing rendered yet). Don't give up on the
        // first miss — a slow list may still be filling in. Bail only after a
        // second full sweep turns up the same rows and still no match.
        const snapshot = (await labelsOf(rows)).join("|");
        const changed = snapshot !== lastSnapshot || (await isBusy(trigger));
        lastSnapshot = snapshot;
        sweeps = changed ? 0 : sweeps + 1;
        if (sweeps >= 2 && snapshot !== "") return false;

        await scroller.evaluate((el) => (el.scrollTop = 0)).catch(() => {});
        await page.waitForTimeout(400);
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
 * Wait for the option list to finish loading after a filter/open.
 *
 * @returns {Promise<'match'|'absent'|'timeout'>}
 *          match   — a matching row is rendered and the list has settled
 *          absent  — the list settled with rows, none of which match
 *          timeout — still empty/loading when the wait ran out
 */
async function waitForResults(page, trigger, wanted, { fuzzy, timeout }) {
    const rows = panelOf(trigger).locator(ROW_SELECTOR);
    const deadline = Date.now() + timeout;
    let previous = null;
    let stable = 0;

    while (Date.now() < deadline) {
        if (await isBusy(trigger)) {
            stable = 0;
            previous = null;
            await page.waitForTimeout(POLL_MS);
            continue;
        }

        const labels = await labelsOf(rows);
        const snapshot = labels.join("|");
        stable = snapshot === previous ? stable + 1 : 0;
        previous = snapshot;

        if (stable >= STABLE_POLLS) {
            if (matchIndex(labels, wanted, fuzzy) !== -1) return "match";
            // A settled, non-empty list that lacks the value is a real miss;
            // a settled *empty* list usually means the fetch hasn't landed.
            if (labels.length > 0) return "absent";
        }

        await page.waitForTimeout(POLL_MS);
    }
    return "timeout";
}

function matchIndex(labels, wanted, fuzzy) {
    const exact = labels.indexOf(wanted);
    if (exact !== -1) return exact;
    if (!fuzzy) return -1;
    return labels.findIndex((l) => l.includes(wanted) || wanted.includes(l));
}

async function labelsOf(rows) {
    const count = await rows.count().catch(() => 0);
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
    const { filter = false, closeTimeout = 5000 } = opts;

    if (!(await openPanel(page, trigger))) return false;

    for (const label of path) {
        const clicked = await clickOption(page, trigger, label, { ...opts, filter });
        if (!clicked) {
            await closePanel(page, trigger);
            return false;
        }
        // The next level renders in place of the one just clicked — give the
        // swap a beat, then wait for real content instead of a fixed delay.
        if (label !== path[path.length - 1]) {
            await page.waitForTimeout(300);
            await waitForPanelReady(page, trigger, { timeout: 15000 });
        }
    }

    // Picking a leaf closes the panel.
    await panelOf(trigger)
        .waitFor({ state: "detached", timeout: closeTimeout })
        .catch(() => {});
    return true;
}
