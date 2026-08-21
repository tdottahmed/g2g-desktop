/**
 * login.js — Opens a visible Chromium browser for one G2G account so the user
 * can log in (or refresh an expired session) by hand.
 *
 * Usage:
 *   node login.js --email=<account email>
 *
 * Loads the account's saved cookies if present. If the session is still
 * valid, the browser just opens on g2g.com. Otherwise it opens the login
 * page for the user to complete manually (email/password, OTP, CAPTCHA —
 * whatever g2g.com asks for). Once a successful login is detected, fresh
 * cookies are saved back to the account's cookie file automatically.
 *
 * The browser stays open indefinitely — this process only exits when it
 * receives SIGTERM/SIGINT (dashboard "Stop" button) or when the browser
 * window itself is closed by the user.
 */

import "./env-loader.js";
import { saveAuthState, isLoggedIn, isSignedInHere } from "./utils/auth.js";
import { BASE_URL, cookieFileFor, launchBrowser } from "./utils/browser.js";

const args     = process.argv.slice(2);
const emailArg = args.find((a) => a.startsWith("--email="));
const account  = emailArg ? emailArg.split("=")[1] : null;

if (!account) {
    console.error("❌ Usage: node login.js --email=<account email>");
    process.exit(1);
}

const cookieFile = cookieFileFor(account);

async function main() {
    console.log("🔑 G2G Manual Login");
    console.log(`   Account : ${account}`);
    console.log(`   Cookies : ${cookieFile}`);

    // Same launcher as every other script, but always visible so the user can
    // complete OTP / CAPTCHA. The saved session is restored at context creation.
    const { browser, context, page, restored } = await launchBrowser({
        headless: false,
        storageState: cookieFile,
    });

    let shuttingDown = false;
    const shutdown = async () => {
        if (shuttingDown) return;
        shuttingDown = true;
        await browser.close().catch(() => {});
        process.exit(0);
    };

    browser.on("disconnected", shutdown); // user closed the browser window
    process.on("SIGTERM", shutdown);      // dashboard "Stop" button
    process.on("SIGINT", shutdown);       // Ctrl+C when run standalone

    if (restored) console.log("   🍪 Restored saved session — checking validity...");

    let loggedIn = restored && (await isLoggedIn(page, BASE_URL));

    if (loggedIn) {
        console.log("   ✅ Session is valid — you're logged in.\n");
    } else {
        console.log("   ℹ️  Not logged in — opening login page. Please log in manually.\n");
        await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
    }

    console.log("   🌐 Browser stays open — click Stop in the dashboard or close the window when done.\n");

    // Watch for a manually-completed login so the refreshed session gets saved.
    while (!shuttingDown) {
        if (!loggedIn) {
            const url = page.url();
            if (!url.includes("/login") && !url.includes("/sign-in")) {
                // Checked in place: reloading here would wipe an OTP form
                // the user is still filling in.
                const nowLoggedIn = await isSignedInHere(page, { timeout: 3000 }).catch(() => false);
                if (nowLoggedIn) {
                    loggedIn = true;
                    console.log("   ✅ Login detected — saving session...");
                    await saveAuthState(context, cookieFile);
                }
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
    }
}

main().catch((err) => {
    console.error("❌ Fatal error:", err.message);
    process.exit(1);
});
