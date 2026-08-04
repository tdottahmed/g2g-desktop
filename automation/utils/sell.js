import { humanDelay } from "./index.js";
import { GAME_BRANDS } from "../templates/games.js";
import { pick, readLabel } from "./g-select.js";

// ─── "Type of service" selection (new g2g UI, 2026-08) ───────────────────────
// The sell page now opens with two cards ("Digital Products" / "Rent Time
// Services"). Picking a card reveals a #service-list dropdown whose rows drill
// down one level (Gaming ▸ Game Accounts). Only after that does the familiar
// #brand-list ("Select brand") field appear.
const SERVICE_CATEGORY = "Digital Products";
const SERVICE_PATH = ["Gaming", "Game Accounts"];

export async function navigateToSellOffers(page) {
    try {
        console.log("🌐 Navigating to sell offers page...");
        await page.goto("https://www.g2g.com/offers/sell", {
            waitUntil: "domcontentloaded",
        });
        return true;
    } catch (error) {
        console.error("❌ Failed to navigate to sell offers:", error.message);
        return false;
    }
}

/**
 * Pick the offer category on the sell page.
 *
 * Tries the current UI first ("Type of service" cards + drill-down dropdown) and
 * falls back to the legacy ".g-nav-btn Accounts" layout if that isn't present.
 */
export async function clickAccountsCategory(page) {
    // Expand viewport for headless mode. Throws when the context was created
    // with `viewport: null` (maximized window) — harmless, so ignore it.
    await page
        .setViewportSize({ width: 1600, height: 900 })
        .catch(() => {});

    const hasNewUi = await page
        .waitForSelector(`${serviceCardSelector(SERVICE_CATEGORY)}, #service-list`, {
            timeout: 15000,
            state: "attached",
        })
        .then(() => true)
        .catch(() => false);

    if (hasNewUi) {
        return selectServiceType(page);
    }

    console.log("ℹ️ 'Type of service' cards not found — trying legacy layout");
    return clickLegacyAccountsCategory(page);
}

/** CSS for a "Type of service" card, matched on its bold label. */
function serviceCardSelector(label) {
    return `div.cursor-pointer:has(> div:text-is("${label}"))`;
}

/**
 * Select the service category card and drill through the sub-service dropdown.
 *
 * @param {import('playwright').Page} page
 * @param {{category?: string, path?: string[]}} [opts]
 *        category — top card, e.g. 'Digital Products'
 *        path     — dropdown rows to click in order, e.g. ['Gaming', 'Game Accounts']
 */
export async function selectServiceType(page, opts = {}) {
    const category = opts.category ?? SERVICE_CATEGORY;
    const path = opts.path ?? SERVICE_PATH;
    const expected = path.join(" / ");

    try {
        console.log(`🖱️ Selecting service: ${category} → ${expected}`);

        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(500);

        // ── Step 1: the category card ────────────────────────────────────────
        const card = page.locator(serviceCardSelector(category)).first();
        await card.waitFor({ state: "visible", timeout: 10000 });

        const alreadySelected = await card
            .evaluate((el) => el.classList.contains("g-border-selected"))
            .catch(() => false);

        if (alreadySelected) {
            console.log(`✅ '${category}' already selected`);
        } else {
            await card.scrollIntoViewIfNeeded();
            await card.click();
            await page.waitForTimeout(1000);
            console.log(`✅ Selected category: ${category}`);
        }

        // ── Step 2: the sub-service dropdown ─────────────────────────────────
        const serviceButton = page.locator("#service-list button").first();
        await serviceButton.waitFor({ state: "visible", timeout: 10000 });

        const currentValue = await readLabel(serviceButton);
        if (currentValue.toLowerCase() === expected.toLowerCase()) {
            console.log(`✅ Service already set to '${expected}'`);
            return true;
        }

        // ── Step 3: walk the drill-down levels ───────────────────────────────
        if (!(await pick(page, serviceButton, path))) {
            console.log(`❌ Could not walk the service path: ${expected}`);
            return false;
        }
        await page.waitForTimeout(1000);

        const finalValue = await readLabel(serviceButton);
        if (!finalValue.toLowerCase().includes(path[path.length - 1].toLowerCase())) {
            console.log(`❌ Service selection did not stick (shows '${finalValue}')`);
            return false;
        }

        console.log(`✅ Service selected: ${finalValue}`);
        return true;
    } catch (error) {
        console.error("❌ Failed to select service type:", error.message);
        await page.keyboard.press("Escape").catch(() => {});
        return false;
    }
}

async function clickLegacyAccountsCategory(page) {
    try {
        console.log("🖱️ Clicking on Accounts category...");

        // Wait for navigation buttons to appear
        await page.waitForSelector(".g-nav-btn, .g-card-no-deco", {
            timeout: 10000,
            state: "attached",
        });

        // Scroll to top to ensure visibility
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(500);

        // Check all .g-nav-btn nodes
        const navButtons = page.locator(".g-nav-btn");
        const navCount = await navButtons.count();
        let accountsButton = null;

        for (let i = 0; i < navCount; i++) {
            const btn = navButtons.nth(i);
            let text = "";
            try {
                text = (await btn.innerText()).trim().replace(/\s+/g, " ");
            } catch {}
            if (text.toLowerCase().includes("accounts")) {
                accountsButton = btn;
                break;
            }
        }

        // Fallback selectors
        if (!accountsButton) {
            const fallbacks = [
                page.locator('button:has-text("Accounts")'),
                page.locator('a:has-text("Accounts")'),
                page.locator("text=Accounts"),
            ];
            for (const loc of fallbacks) {
                if ((await loc.count()) > 0) {
                    accountsButton = loc.first();
                    break;
                }
            }
        }

        if (!accountsButton) {
            console.log("❌ Could not find Accounts button");
            return false;
        }

        // Scroll and ensure visibility
        await accountsButton.scrollIntoViewIfNeeded();
        await page.waitForTimeout(500);
        await accountsButton.waitFor({ state: "visible", timeout: 5000 });

        // Try click with retries (for flaky DOM)
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                await accountsButton.click({ force: true });
                console.log("✅ Successfully clicked Accounts");
                return true;
            } catch (e) {
                console.log(
                    `⚠️ Click attempt ${attempt + 1} failed, retrying...`
                );
                await page.waitForTimeout(1000);
            }
        }

        console.log("❌ Failed to click after retries");
        return false;
    } catch (error) {
        console.error("❌ Failed to click Accounts category:", error.message);
        return false;
    }
}

export async function handleProtectAccountPopup(page, { timeout = 5000 } = {}) {
    try {
        console.log("🔍 Checking for 'Protect Your Account' popup...");

        await page.waitForTimeout(1000);

        const popupSelector = '.q-card:has-text("Protect Your Account")';
        const popupExists = await page
            .waitForSelector(popupSelector, {
                timeout,
                state: "attached",
            })
            .catch(() => false);

        if (popupExists) {
            console.log("🛡️ Popup detected");

            const checkbox = page.locator(
                '.q-checkbox:has-text("Do not remind me again")'
            );
            if ((await checkbox.count()) > 0) {
                await checkbox.click();
                await humanDelay(100, 300);
            }

            const understoodButton = page.locator(
                'button:has-text("Understood")'
            );
            if ((await understoodButton.count()) > 0) {
                await understoodButton.click();
                console.log("✅ Clicked 'Understood' button");

                await page.waitForSelector(popupSelector, {
                    state: "detached",
                    timeout: 5000,
                });
                console.log("✅ Popup dismissed successfully");
            }
        } else {
            console.log("✅ No popup detected");
        }

        return true;
    } catch (error) {
        console.error("❌ Failed to handle popup:", error.message);
        return false;
    }
}

export async function selectGameBrand(page, game = "clash_of_clans") {
    const gameName = GAME_BRANDS[game] ?? game;
    return _selectGameBrand(page, gameName);
}

async function _selectGameBrand(page, gameName) {
    try {
        console.log(`🎮 Selecting game brand: ${gameName}`);

        // The brand field only renders once the service is set.
        const trigger = page.locator('#brand-list button, button:has-text("Select brand")').first();
        await trigger.waitFor({ state: "visible", timeout: 15000 });

        // Brand options are fetched as you type — pick() polls for the match
        // instead of sleeping for a fixed stretch.
        if (!(await pick(page, trigger, [gameName], { filter: true }))) {
            console.log(`❌ Could not find game: ${gameName}`);
            return false;
        }

        await page.waitForTimeout(1000);
        console.log(`✅ Selected game: ${await readLabel(trigger)}`);
        return true;
    } catch (error) {
        console.error("❌ Failed to select game brand:", error.message);
        await page.keyboard.press("Escape").catch(() => {});
        return false;
    }
}

export async function clickContinueButton(page) {
    try {
        console.log("➡️ Clicking Continue button...");

        await page.waitForSelector('a:has-text("Continue")', {
            timeout: 5000,
        });
        const continueButton = page.locator('a:has-text("Continue")');
        await continueButton.click();

        console.log("✅ Continue button clicked successfully");
        return true;
    } catch (error) {
        console.error("❌ Failed to click Continue button:", error.message);
        return false;
    }
}

/**
 * Navigate to Accounts section for a given game, ready for clicking Continue.
 * @param {import('playwright').Page} page
 * @param {string} game — game slug (e.g. 'clash_of_clans', 'brawl_stars')
 */
export async function navigateToAccountsSection(page, game = "clash_of_clans") {
    await page.waitForTimeout(3000);
    const navSuccess = await navigateToSellOffers(page);
    if (!navSuccess) return false;

    // The popup can land on page load and swallow clicks on the service cards,
    // so clear it first (short probe) and again afterwards for the legacy flow.
    await handleProtectAccountPopup(page, { timeout: 2000 });

    const clickSuccess = await clickAccountsCategory(page);
    if (!clickSuccess) return false;

    const popupHandled = await handleProtectAccountPopup(page, { timeout: 2000 });
    if (!popupHandled) return false;

    const gameSelected = await selectGameBrand(page, game);
    if (!gameSelected) return false;

    console.log(`✅ Navigated to Accounts section for: ${GAME_BRANDS[game] ?? game}`);
    return true;
}
