/**
 * Shared Playwright browser bootstrap.
 *
 * Every script (runner.js, delete-offers.js, delete-specific-offers.js) uses the
 * same window and context settings so pages render identically everywhere:
 *   • --start-maximized + viewport: null → the page fills the real window rather
 *     than being letterboxed into a fixed size (g2g's layout is width-sensitive)
 *   • --window-size when headless → without it a headless window is 800×600 and
 *     g2g switches to its mobile layout: the Manage offer filters collapse into
 *     a single "Filter" button and the offer table is replaced by cards, so no
 *     rows or checkboxes exist to drive
 *   • clipboard permissions → required by the media-gallery paste fallback
 */

import path from "path";
import { existsSync, mkdirSync } from "fs";
import { fileURLToPath } from "url";
import { chromium } from "playwright";
import { ensureLoggedIn, saveAuthState } from "./auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const HEADLESS = process.env.HEADLESS === "true";
export const SLOW_MO = parseInt(process.env.SLOW_MO ?? "120", 10);
export const BASE_URL = process.env.G2G_BASE_URL ?? "https://www.g2g.com";

export const COOKIES_DIR = path.resolve(
    process.env.COOKIES_DIR ?? path.join(__dirname, "..", "cookies")
);

/** Cookie/localStorage file for an account, keyed by the email's local part. */
export function cookieFileFor(email) {
    mkdirSync(COOKIES_DIR, { recursive: true });
    return path.join(COOKIES_DIR, `${email.split("@")[0]}.json`);
}

/** Password from the environment, per-account first then the shared fallback. */
export function passwordFor(email) {
    const prefix = email.split("@")[0].toUpperCase();
    return process.env[`G2G_PASS_${prefix}`] ?? process.env.G2G_PASSWORD ?? "";
}

/** Window used for headless runs, where --start-maximized has no effect. */
export const HEADLESS_WINDOW = { width: 1920, height: 1080 };

/**
 * Seconds to let g2g's SPA settle after the session is restored, before the
 * first real navigation. The app bootstraps its token asynchronously; hitting a
 * protected route too early lands on the login screen.
 */
export const SETTLE_MS = parseInt(process.env.PAGE_SETTLE_SECONDS ?? "5", 10) * 1000;

/** Markers that only render for a signed-in user. */
const SIGNED_IN_MARKER = "#user-profile-info, .header-sell-btn, a[href='/offers/sell']";

/**
 * Launch a browser + context + page with the shared settings.
 *
 * @param {{headless?: boolean, slowMo?: number, storageState?: string|null}} [opts]
 *        storageState — path to a saved session; restored once at context
 *        creation (cookies *and* localStorage) rather than re-applied per page.
 */
export async function launchBrowser({ headless = HEADLESS, slowMo = SLOW_MO, storageState = null } = {}) {
    const args = headless
        ? [`--window-size=${HEADLESS_WINDOW.width},${HEADLESS_WINDOW.height}`]
        : ["--start-maximized"];

    const browser = await chromium
        .launch({ headless, slowMo, args })
        .catch((err) => {
            if (err.message.includes("Executable doesn't exist")) {
                console.error("\n❌  Playwright browser not installed. Run:\n");
                console.error("      npx playwright install chromium\n");
                process.exit(1);
            }
            throw err;
        });

    const restore = storageState && existsSync(storageState) ? storageState : undefined;
    const context = await browser.newContext({
        viewport: null,
        permissions: ["clipboard-read", "clipboard-write"],
        ...(restore ? { storageState: restore } : {}),
    });
    const page = await context.newPage();

    return { browser, context, page, restored: Boolean(restore) };
}

/**
 * Give the signed-in shell time to appear before navigating on.
 * Returns as soon as a signed-in marker renders, then pauses briefly so the
 * app's token bootstrap finishes — a protected route opened mid-bootstrap
 * redirects to /login.
 */
export async function waitForSessionReady(page, { timeout = 25000, extraMs = SETTLE_MS } = {}) {
    const found = await page
        .waitForSelector(SIGNED_IN_MARKER, { state: "attached", timeout })
        .then(() => true)
        .catch(() => false);

    await page.waitForTimeout(extraMs);
    return found;
}

/** True when g2g has bounced us to the login screen. */
export async function isOnLoginPage(page) {
    const url = page.url();
    if (url.includes("/login") || url.includes("/sign-in")) return true;
    return (await page.locator('input[type="password"]').count().catch(() => 0)) > 0;
}

/**
 * Launch a browser and sign the account in, reusing the saved session when it is
 * still valid — the same auth path the posting runner uses.
 *
 * @returns {Promise<{browser, context, page, cookieFile, loggedIn: boolean}>}
 */
export async function launchAuthenticated(email, { password, baseUrl = BASE_URL } = {}) {
    const cookieFile = cookieFileFor(email);
    const { browser, context, page, restored } = await launchBrowser({ storageState: cookieFile });

    if (restored) console.log(`   🍪 Restored session from ${cookieFile}`);

    const loggedIn = await ensureLoggedIn(page, context, {
        baseUrl,
        email,
        password: password ?? passwordFor(email),
        cookieFile,
        preloaded: restored,
    });

    // Let the signed-in shell finish booting before anything navigates on.
    if (loggedIn) await waitForSessionReady(page);

    return { browser, context, page, cookieFile, loggedIn };
}

/** Persist refreshed session tokens, then close the browser. */
export async function closeBrowser(browser, context, cookieFile) {
    if (context && cookieFile) await saveAuthState(context, cookieFile).catch(() => {});
    if (browser) await browser.close().catch(() => {});
}
