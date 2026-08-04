/**
 * Playwright form-filling helpers for g2g.com offer creation.
 * Supports all 6 games via GAME_FIELD_SPECS in templates/games.js.
 */

import { GAME_FIELD_SPECS } from "../templates/games.js";
import { humanDelay } from "./index.js";
import { navigateToAccountsSection } from "./sell.js";

// ─── Public API ───────────────────────────────────────────────────────────────

/** Fill every field in the g2g.com offer form for one template. */
export async function fillOfferForm(page, template) {
    const game     = template.game || "clash_of_clans";
    const gameData = template.game_data || {};

    console.log(`📝 Filling form: "${template.Title}" [${game}]`);

    await page.waitForLoadState("domcontentloaded");
    await page.waitForTimeout(2000);

    await fillGameDetails(page, game, gameData);
    await fillTitleAndDescription(page, template.Title, template.Description);
    await fillPricingSection(page, template["Default price (unit)"], template["Minimum purchase quantity"]);
    await fillMediaGallery(page, template.mediaData || []);

    await selectManualDelivery(page);
    await page.waitForTimeout(1000);
    await setDeliveryHour(page, 0);
    await page.waitForTimeout(1000);
    await setDeliveryMinute(page, 10);

    console.log(`✅ Form filled: "${template.Title}"`);
}

/**
 * Submit and click 'Add new offer' → 'Continue' to open a blank form for the next offer.
 *
 * @param {import('playwright').Page} page
 * @param {{game?: string}} [opts] game slug — used to re-pick service + brand if
 *        'Add new offer' drops us on a blank sell page instead of a pre-filled one.
 */
export async function submitFormAndAddNew(page, opts = {}) {
    console.log("🚀 Submitting form...");
    await submitForm(page);

    const successDialog = page.locator(
        '.q-dialog__inner .q-card:has-text("Your offer has been published")'
    );
    try {
        await successDialog.waitFor({ state: "visible", timeout: 30000 });
        console.log("✅ Success dialog appeared");
    } catch {
        console.log("⚠️  Success dialog not detected, continuing...");
    }

    const addNewOfferBtn = page.locator('button:has-text("Add new offer")');
    try {
        await addNewOfferBtn.waitFor({ state: "visible", timeout: 15000 });
        await addNewOfferBtn.click();
        console.log("✅ Clicked 'Add new offer'");

        // Normally the sell page comes back with service + brand still filled in,
        // so Continue is right there. If it isn't (blank "Type of service" cards),
        // walk the selection again for this game.
        const continueReady = await page
            .waitForSelector('a:has-text("Continue")', { timeout: 20000 })
            .then(() => true)
            .catch(() => false);

        if (!continueReady) {
            if (!opts.game) {
                console.log("❌ Continue not found and no game given to re-select");
                return false;
            }
            console.log("⚠️  Sell page came back blank — re-selecting service and brand");
            const reselected = await navigateToAccountsSection(page, opts.game);
            if (!reselected) return false;
            await page.waitForSelector('a:has-text("Continue")', { timeout: 20000 });
        }

        await page.locator('a:has-text("Continue")').click();
        console.log("✅ Clicked Continue for next offer");
        return true;
    } catch {
        console.log("❌ 'Add new offer' flow failed");
        return false;
    }
}

/** Click the Publish button (final submit, no next-offer flow). */
export async function submitForm(page) {
    try {
        const publishBtn = page.locator('button:has-text("Publish")').first();
        if ((await publishBtn.count()) === 0) {
            console.log("❌ Publish button not found");
            return false;
        }
        await publishBtn.scrollIntoViewIfNeeded();
        await publishBtn.click({ force: true });
        await page.waitForTimeout(1000);
        console.log("✅ Publish clicked");
        return true;
    } catch (error) {
        console.error("❌ Failed to click Publish:", error.message);
        return false;
    }
}

// ─── Game-specific detail section ────────────────────────────────────────────

async function fillGameDetails(page, game, gameData) {
    const specs = GAME_FIELD_SPECS[game];
    if (!specs) {
        console.log(`⚠️  No field spec for game "${game}" — skipping game details`);
        return;
    }

    // Section index 0 = Service/type selector (pre-filled by navigation — skip).
    // Section index 1 = game-specific attributes (Levels, Details, etc.).
    const section = page.locator(".g-cu-form-card__section").nth(1);
    try {
        await section.waitFor({ state: 'attached', timeout: 10000 });
    } catch (err) {
        console.log("❌ Game details section not found on page");
        return;
    }

    const dropdownBtns = section.locator(".g-btn-select");
    const textInputs = section.locator('input:not([type=hidden]):not([placeholder="Type to filter"]), textarea');

    let dropIdx = 0;
    let textIdx = 0;

    for (let i = 0; i < specs.length; i++) {
        const { key, label, type } = specs[i];
        const value = gameData[key];

        if (value === undefined || value === null || value === "") {
            console.log(`⏭  Skipping ${label} (no value in game_data)`);
            if (type === "dropdown") dropIdx++;
            else textIdx++;
            continue;
        }

        if (type === "dropdown") {
            const btn = dropdownBtns.nth(dropIdx);
            try {
                await btn.waitFor({ state: 'attached', timeout: 8000 });
                await selectDropdownOption(page, section, btn, String(value), label);
            } catch (err) {
                console.log(`❌ Dropdown not found for ${label} (index ${dropIdx})`);
            }
            dropIdx++;
        } else {
            const input = textInputs.nth(textIdx);
            try {
                await input.waitFor({ state: 'attached', timeout: 8000 });
                await fillInputField(page, input, String(value), label);
            } catch (err) {
                console.log(`❌ Input not found for ${label} (index ${textIdx})`);
            }
            textIdx++;
        }
        await page.waitForTimeout(500);
    }
}

// ─── Title & Description ──────────────────────────────────────────────────────

async function fillTitleAndDescription(page, title, description) {
    // Section index 2: Title & Description (after Service=0, Levels=1).
    const section = page.locator(".g-cu-form-card__section").nth(2);
    if ((await section.count()) === 0) {
        console.log("❌ Title/Description section not found");
        return;
    }

    // Go directly to input/textarea instead of field wrappers. The col-12
    // structure in this section can have nested col-12s that break index-based
    // selection. Title is always a single-line input; description is a textarea.
    if (title) {
        const titleInput = section.locator("input:not([type=hidden])").first();
        if ((await titleInput.count()) === 0) {
            console.log("❌ Title input not found");
        } else {
            await humanDelay(300, 600);
            await titleInput.click({ clickCount: 3 });
            await titleInput.fill(title);
            console.log(`✅ Filled Title: ${title}`);
            await page.waitForTimeout(500);
        }
    }

    if (description) {
        const descInput = section.locator("textarea").first();
        if ((await descInput.count()) === 0) {
            console.log("❌ Description textarea not found");
        } else {
            await humanDelay(300, 600);
            await descInput.click({ clickCount: 3 });
            await descInput.fill(description);
            console.log("✅ Filled Description");
            await page.waitForTimeout(500);
        }
    }
}

// ─── Pricing ─────────────────────────────────────────────────────────────────

async function fillPricingSection(page, price, minQuantity) {
    try {
        const section = page
            .locator(".g-cu-form-card__section:has-text('Pricing')")
            .first();
        if ((await section.count()) === 0) {
            console.log("❌ Pricing section not found");
            return false;
        }

        const input = section.locator("input.q-field__native").first();
        if ((await input.count()) === 0) {
            console.log("❌ Price input not found");
            return false;
        }

        await input.fill("");
        await input.type(String(price), { delay: 80 });
        console.log(`✅ Filled price: ${price}`);

        if (minQuantity !== undefined && minQuantity !== null) {
            const minQtyInput = section.locator("input.q-field__native").nth(1);
            if ((await minQtyInput.count()) > 0) {
                await minQtyInput.fill("");
                await minQtyInput.type(String(minQuantity), { delay: 80 });
                console.log(`✅ Filled min quantity: ${minQuantity}`);
            }
        }

        return true;
    } catch (error) {
        console.error("❌ Failed to fill price:", error.message);
        return false;
    }
}

// ─── Media gallery ────────────────────────────────────────────────────────────

async function fillMediaGallery(page, medias = []) {
    if (!medias.length) return;

    const section = page
        .locator(".g-cu-form-card__section:has-text('Media gallery')")
        .first();
    if ((await section.count()) === 0) {
        console.log("❌ Media gallery section not found");
        return false;
    }

    let filled = 0;

    for (let i = 0; i < medias.length; i++) {
        const { title, Link } = medias[i];

        // Each row is isolated: one bad row must not abort the rest of the gallery.
        try {
            if (i > 0 && !(await addMediaRow(page, section, i))) {
                console.log(`⚠️  Stopping media fill at #${i + 1} — no new row appeared`);
                break;
            }

            const okTitle = await setMediaField(
                page,
                section.locator('input[placeholder="Media title"]').nth(i),
                title,
                `Media #${i + 1} title`
            );
            await page.waitForTimeout(400);

            const okLink = await setMediaField(
                page,
                section.locator('input[placeholder="https://"]').nth(i),
                Link,
                `Media #${i + 1} link`
            );
            await page.waitForTimeout(400);

            if (okTitle && okLink) filled++;
        } catch (error) {
            console.error(`❌ Media #${i + 1} failed:`, error.message);
        }
    }

    console.log(`🖼️  Media gallery: ${filled}/${medias.length} row(s) filled`);
    return filled === medias.length;
}

/**
 * Click "Add media" and wait for the new row to actually render.
 * g2g disables the button while the current row is still validating, so we wait
 * for it to become enabled rather than letting click() block on actionability.
 */
async function addMediaRow(page, section, index) {
    const rows      = section.locator('input[placeholder="Media title"]');
    const before    = await rows.count();
    const addBtnAll = section.locator("button:visible").filter({ hasText: /add (more )?media/i });

    if ((await addBtnAll.count()) === 0) {
        console.log(`❌ "Add media" button not found (row ${index + 1})`);
        return false;
    }

    const addBtn = addBtnAll.last();
    await addBtn.scrollIntoViewIfNeeded().catch(() => {});

    // Poll for enabled instead of blocking inside click()'s 30s actionability wait.
    const deadline = Date.now() + 15000;
    let enabled = await addBtn.isEnabled().catch(() => false);
    while (!enabled && Date.now() < deadline) {
        await page.waitForTimeout(500);
        enabled = await addBtn.isEnabled().catch(() => false);
    }
    if (!enabled) {
        console.log(`❌ "Add media" stayed disabled for 15s — row ${index} is probably invalid/empty`);
        return false;
    }

    try {
        await addBtn.click({ timeout: 10000 });
    } catch {
        console.log('⚠️  "Add media" normal click failed — retrying with force');
        await addBtn.click({ force: true, timeout: 10000 }).catch(() => {});
    }

    // Wait for the row to exist rather than guessing with a fixed sleep.
    const rowDeadline = Date.now() + 8000;
    while (Date.now() < rowDeadline) {
        if ((await rows.count()) > before) {
            console.log(`➕ Added media row #${index + 1}`);
            return true;
        }
        await page.waitForTimeout(300);
    }
    return false;
}

/**
 * Set one media input and confirm the value actually landed.
 * fill() alone can be dropped by the Vue/Quasar model, and a bare Ctrl+V can miss
 * if focus moved — so we fill, verify, and fall back to a real paste.
 */
async function setMediaField(page, input, value, label) {
    if (value === undefined || value === null || value === "") {
        console.log(`⏭  Skipping ${label} (no value)`);
        return false;
    }

    const wanted = String(value).trim();

    if ((await input.count()) === 0) {
        console.log(`❌ ${label}: input not found`);
        return false;
    }

    try {
        await input.scrollIntoViewIfNeeded().catch(() => {});
        await input.click({ timeout: 10000 });
        await input.fill("");
        await input.fill(wanted);

        let actual = (await input.inputValue()).trim();

        if (actual !== wanted) {
            console.log(`⚠️  ${label}: fill() did not stick — retrying via clipboard paste`);
            await input.click({ timeout: 10000 });
            await pasteText(page, wanted);
            await page.waitForTimeout(400);
            actual = (await input.inputValue()).trim();
        }

        // Blur so Quasar runs its validation and enables the next "Add media".
        await input.evaluate((el) => el.blur()).catch(() => {});
        await page.waitForTimeout(200);

        if (actual !== wanted) {
            console.log(`❌ ${label}: value mismatch — expected "${wanted}", got "${actual}"`);
            return false;
        }

        console.log(`✅ ${label}: ${wanted}`);
        return true;
    } catch (error) {
        console.log(`❌ ${label}: ${error.message.split("\n")[0]}`);
        return false;
    }
}

// ─── Delivery ─────────────────────────────────────────────────────────────────

async function selectManualDelivery(page) {
    try {
        const radio = await resolveDeliveryRadio(page, "Manual delivery", /manual/i);
        if (!radio) {
            console.log("❌ Manual delivery radio not found");
            return;
        }
        if ((await radio.getAttribute("aria-checked")) === "true") {
            console.log("✅ Manual delivery already selected");
        } else {
            await radio.click();
            console.log("✅ Selected Manual delivery");
            await page.waitForTimeout(1000);
        }
    } catch (error) {
        console.error("❌ Failed to select Manual delivery:", error.message);
    }
}

async function selectInstantDelivery(page) {
    try {
        const radio = await resolveDeliveryRadio(page, "Instant delivery", /instant/i);
        if (!radio) {
            console.log("❌ Instant delivery radio not found");
            return;
        }
        if ((await radio.getAttribute("aria-checked")) !== "true") {
            await radio.click();
            console.log("✅ Selected Instant delivery");
            await page.waitForTimeout(1000);
        }
    } catch (error) {
        console.error("❌ Failed to select Instant delivery:", error.message);
    }
}

/**
 * Find a delivery-type radio button. Tries aria-label first (exact match),
 * then falls back to role+text for cases where g2g changes label casing/wording.
 */
async function resolveDeliveryRadio(page, ariaLabel, textPattern) {
    let radio = page.locator(`div[role="radio"][aria-label="${ariaLabel}"]`);
    if ((await radio.count()) > 0) return radio.first();

    // Fallback: any role=radio whose visible text contains the keyword
    radio = page.locator('div[role="radio"]').filter({ hasText: textPattern });
    if ((await radio.count()) > 0) return radio.first();

    // Last resort: look inside the delivery section for a clickable label
    radio = page
        .locator('.g-cu-form-card__section')
        .filter({ hasText: textPattern })
        .locator('div[role="radio"]')
        .first();
    if ((await radio.count()) > 0) return radio;

    return null;
}

async function setDeliveryHour(page, hourValue) {
    try {
        // Try the specific .left selector first; fall back to first button in the container
        let dropdown = page.locator("div.g-select-text-input .left button").last();
        if ((await dropdown.count()) === 0) {
            dropdown = page.locator("div.g-select-text-input button").first();
        }
        if ((await dropdown.count()) === 0) {
            console.log("❌ Delivery hour dropdown button not found");
            return false;
        }

        await dropdown.click();
        await page.waitForTimeout(500);

        // Match by leading number: "0 hours", "0 hr", "0h", etc.
        const option = page
            .locator(".q-virtual-scroll__content .q-item__section")
            .filter({ hasText: new RegExp(`^\\s*${escapeRegex(String(hourValue))}\\b`) })
            .first();
        if ((await option.count()) === 0) {
            await page.keyboard.press("Escape").catch(() => {});
            console.log(`❌ Delivery hour option not found for value: ${hourValue}`);
            return false;
        }

        const chosenText = await option.innerText().then(t => t.trim()).catch(() => hourValue);
        await option.scrollIntoViewIfNeeded();
        await option.click({ force: true });
        console.log(`✅ Delivery hour: ${chosenText}`);
        await page.waitForTimeout(500);
        return true;
    } catch (error) {
        console.error("❌ Failed to set delivery hour:", error.message);
        await page.keyboard.press("Escape").catch(() => {});
        return false;
    }
}

async function setDeliveryMinute(page, minValue) {
    try {
        // Try the specific .right selector first; fall back to last button in the container
        let dropdown = page.locator("div.g-select-text-input .right button").first();
        if ((await dropdown.count()) === 0) {
            dropdown = page.locator("div.g-select-text-input button").last();
        }
        if ((await dropdown.count()) === 0) {
            console.log("❌ Delivery minute dropdown button not found");
            return false;
        }

        await dropdown.click();
        await page.waitForTimeout(500);

        // Match by leading number: "30 mins", "30 min", "30m", etc.
        const option = page
            .locator(".q-virtual-scroll__content .q-item__section")
            .filter({ hasText: new RegExp(`^\\s*${escapeRegex(String(minValue))}\\b`) })
            .first();
        if ((await option.count()) === 0) {
            await page.keyboard.press("Escape").catch(() => {});
            console.log(`❌ Delivery minute option not found for value: ${minValue}`);
            return false;
        }

        const chosenText = await option.innerText().then(t => t.trim()).catch(() => minValue);
        await option.scrollIntoViewIfNeeded();
        await option.click({ force: true });
        console.log(`✅ Delivery minute: ${chosenText}`);
        await page.waitForTimeout(500);
        return true;
    } catch (error) {
        console.error("❌ Failed to set delivery minute:", error.message);
        await page.keyboard.press("Escape").catch(() => {});
        return false;
    }
}

// ─── Low-level field helpers ──────────────────────────────────────────────────

async function selectDropdownOption(page, section, btn, value, label) {
    try {
        console.log(`🔽 Selecting ${label} = ${value}`);
        await humanDelay(300, 500);
        await btn.click({ force: true });
        await page.waitForTimeout(500);

        const filterInput = section.locator('input[placeholder="Type to filter"]').first();
        try {
            await filterInput.waitFor({ state: 'attached', timeout: 5000 });
        } catch (err) {
            await ensureDropdownClosed(page, section, btn);
            console.log(`❌ Filter input not found for "${label}"`);
            return false;
        }

        let filterValue = String(value);
        await filterInput.fill(filterValue);
        await page.waitForTimeout(700);

        let allOptions = section.locator(".q-item__section");

        // If no options found and the value looks like a number (e.g., "70000" or "70000+"), 
        // try formatting with commas since G2G often displays large numbers as "70,000".
        const numMatch = filterValue.match(/^(\d+)(\+?)$/);
        if ((await allOptions.count()) === 0 && numMatch) {
            const formattedValue = Number(numMatch[1]).toLocaleString("en-US") + numMatch[2];
            if (formattedValue !== filterValue) {
                console.log(`⚠️  No options found for "${filterValue}". Retrying filter with "${formattedValue}"...`);
                filterValue = formattedValue;
                await filterInput.fill(filterValue);
                await page.waitForTimeout(700);
                allOptions = section.locator(".q-item__section");
            }
        }

        const exactMatch = allOptions.filter({
            hasText: new RegExp(`^\\s*${escapeRegex(filterValue)}\\s*$`),
        });

        const option = (await exactMatch.count()) > 0
            ? exactMatch.first()
            : allOptions.first();

        if ((await option.count()) === 0) {
            await ensureDropdownClosed(page, section, btn);
            console.log(`❌ No option found for "${value}" in "${label}" dropdown`);
            return false;
        }

        const chosenText = await option.innerText().then(t => t.trim()).catch(() => value);
        await option.click({ force: true });
        await page.waitForTimeout(600);
        console.log(`✅ Selected ${label}: ${chosenText}`);
        return true;
    } catch (error) {
        console.error(`❌ Dropdown "${label}":`, error.message);
        await ensureDropdownClosed(page, section, btn);
        return false;
    }
}

async function ensureDropdownClosed(page, section, btn) {
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(300);
    if ((await section.locator('input[placeholder="Type to filter"]').count()) > 0) {
        await btn.click({ force: true }).catch(() => {});
        await page.waitForTimeout(300);
    }
}

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function fillInputField(page, input, value, label) {
    try {
        await humanDelay(300, 600);
        await input.click({ clickCount: 3 });
        await input.fill(value);
        console.log(`✅ Filled ${label}: ${value}`);
        await page.waitForTimeout(300);
        return true;
    } catch (error) {
        console.error(`❌ Failed to fill ${label}:`, error.message);
        return false;
    }
}

async function pasteText(page, text) {
    await page.evaluate((t) => navigator.clipboard.writeText(t), text);
    await page.keyboard.press("Control+V");
}
