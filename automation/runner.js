/**
 * runner.js — Local Playwright runner for g2g.com offer automation.
 *
 * Fetches pending templates from the live Laravel API, posts them on g2g.com,
 * and reports per-template success/failure back to the API.
 *
 * Usage:
 *   node runner.js            — run once and exit
 *   node runner.js --watch    — poll on the interval defined by WATCH_INTERVAL_SECONDS
 *   node runner.js --status   — check API connectivity and exit
 *
 * Required environment variables (copy .env.example to .env and fill in):
 *   LARAVEL_API_URL, API_KEY, COOKIES_DIR
 */

import "./env-loader.js";
import path from "path";
import { fileURLToPath } from "url";
import { spawn }                                                      from "child_process";
import { heartbeat, fetchPending, reportSuccess, reportFailed,
         fetchPendingDeleteAll }                                       from "./api-client.js";
import { BASE_URL, HEADLESS, SLOW_MO, COOKIES_DIR,
         launchAuthenticated, closeBrowser }                           from "./utils/browser.js";
import { navigateToAccountsSection, clickContinueButton } from "./utils/sell.js";
import { fillOfferForm, submitFormAndAddNew, submitForm } from "./utils/form-filler.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const WATCH_INTERVAL = parseInt(process.env.WATCH_INTERVAL_SECONDS ?? "60", 10);
// Pause between each offer posting. 0 = post back-to-back; unset/blank falls back to 5.
const postIntervalRaw = parseInt(process.env.POST_INTERVAL_SECONDS ?? "", 10);
const POST_INTERVAL   = Number.isFinite(postIntervalRaw) && postIntervalRaw >= 0 ? postIntervalRaw : 5;

const args          = process.argv.slice(2);
const MODE          = args.includes("--watch")  ? "watch"
                    : args.includes("--status") ? "status"
                    :                              "run";
const accountIdArg  = args.find((a) => a.startsWith("--account-id="));
const ACCOUNT_ID    = accountIdArg ? accountIdArg.split("=")[1] : null;

// ─── Entry point ─────────────────────────────────────────────────────────────

async function main() {
    console.log("🤖 g2g Offer Automation Runner");
    console.log(`   Mode      : ${MODE}`);
    console.log(`   Account   : ${ACCOUNT_ID ?? "all"}`);
    console.log(`   API URL   : ${process.env.LARAVEL_API_URL}`);
    console.log(`   Cookies   : ${COOKIES_DIR}`);
    console.log(`   Headless  : ${HEADLESS}`);
    console.log(`   Post gap  : ${POST_INTERVAL}s between offers`);

    if (MODE === "status") {
        await checkStatus();
        return;
    }

    if (MODE === "watch") {
        console.log(`\n👀 Watch mode — polling every ${WATCH_INTERVAL}s\n`);
        while (true) {
            await runOnce();
            console.log(`\n⏳ Next run in ${WATCH_INTERVAL}s...`);
            await delay(WATCH_INTERVAL * 1000);
        }
    } else {
        await runOnce();
    }
}

async function checkStatus() {
    try {
        const result = await heartbeat();
        console.log("✅ API reachable:", result);
        process.exit(0);
    } catch (error) {
        console.error("❌ API unreachable:", error.message);
        process.exit(1);
    }
}

async function runOnce() {
    console.log(`\n[${new Date().toLocaleTimeString()}] Fetching pending templates...`);

    // ── Posting ──
    let data;
    try {
        data = await fetchPending(ACCOUNT_ID);
    } catch (error) {
        console.error("❌ Failed to fetch pending templates:", error.message);
        return;
    }

    const { users = [] } = data;

    if (users.length === 0) {
        console.log("ℹ️  No pending templates right now.");
    } else {
        const totalTemplates = users.reduce((sum, u) => sum + u.templates.length, 0);
        console.log(`📋 Found ${totalTemplates} template(s) across ${users.length} user(s)`);

        for (const userGroup of users) {
            await processUserGroup(userGroup);
        }
    }

    // ── Delete-all queue (skipped in single-account mode) ────────────────────
    if (!ACCOUNT_ID) {
        let deleteData;
        try {
            deleteData = await fetchPendingDeleteAll();
        } catch (error) {
            console.error("❌ Failed to fetch pending delete-all queue:", error.message);
            console.log("✅ Run complete.");
            return;
        }

        const { users: deleteUsers = [] } = deleteData;

        if (deleteUsers.length > 0) {
            console.log(`\n🗑️  ${deleteUsers.length} account(s) queued for delete-all — spawning delete-offers.js`);
            await runDeleteAll();
        }
    }

    console.log("✅ Run complete.");
}

function runDeleteAll() {
    return new Promise((resolve) => {
        const child = spawn("node", ["delete-offers.js", "--api"], {
            cwd:   __dirname,
            env:   process.env,
            stdio: "inherit",
        });
        child.on("close", (code) => {
            if (code !== 0) console.warn(`⚠️  delete-offers.js exited with code ${code}`);
            resolve();
        });
        child.on("error", (err) => {
            console.error("❌ Failed to spawn delete-offers.js:", err.message);
            resolve();
        });
    });
}

// ─── Per-user processing ──────────────────────────────────────────────────────

async function processUserGroup(userGroup) {
    const { user_id: userId, email, password, templates } = userGroup;
    const emailPrefix = email.split("@")[0];
    const cookieFile  = path.join(COOKIES_DIR, `${emailPrefix}.json`);

    console.log(`\n👤 Processing user: ${email} (${templates.length} template(s))`);
    console.log(`   Cookie file: ${cookieFile}`);

    let browser = null;
    let context = null;
    let page    = null;

    try {
        // Same launcher, viewport and auth path everywhere (see utils/browser.js).
        const session = await launchAuthenticated(email, { password, baseUrl: BASE_URL });
        browser = session.browser;
        context = session.context;
        page    = session.page;

        if (!session.loggedIn) {
            console.error(`❌ Authentication failed for ${email}. Skipping all templates.`);
            for (const t of templates) {
                await reportFailed(t.template_id, "Authentication failed", { email }, userId).catch(() => {});
            }
            return;
        }

        // ── Group templates by game, then post each game batch ──
        const byGame = groupByGame(templates);
        const gameEntries = Object.entries(byGame);

        for (const [game, gameTemplates] of gameEntries) {
            console.log(`\n🎮 Game: ${game} (${gameTemplates.length} template(s))`);

            // A slow page/connection can leave the game list unloaded — one
            // clean reload usually gets it, so retry before writing the batch off.
            let navSuccess = await navigateToAccountsSection(page, game);
            if (!navSuccess) {
                console.log(`   🔁 Retrying navigation for ${game}...`);
                navSuccess = await navigateToAccountsSection(page, game);
            }
            if (!navSuccess) {
                console.error(`❌ Failed to navigate to Accounts section for ${game}`);
                for (const t of gameTemplates) {
                    await reportFailed(t.template_id, `Navigation failed for game: ${game}`, {
                        game,
                    }, userId).catch(() => {});
                }
                continue; // Try next game
            }

            const continueSuccess = await clickContinueButton(page);
            if (!continueSuccess) {
                console.error(`❌ Failed to click Continue for ${game}`);
                for (const t of gameTemplates) {
                    await reportFailed(t.template_id, "Failed to click Continue button", {}, userId).catch(() => {});
                }
                continue;
            }

            for (let i = 0; i < gameTemplates.length; i++) {
                const template = gameTemplates[i];
                const isLast   = i === gameTemplates.length - 1;

                if (i > 0 && POST_INTERVAL > 0) {
                    console.log(`   ⏸️  Waiting ${POST_INTERVAL}s before next offer...`);
                    await delay(POST_INTERVAL * 1000);
                }

                console.log(`\n   🔄 [${i + 1}/${gameTemplates.length}] ${template.Title}`);

                const startedAt = Date.now();

                try {
                    await fillOfferForm(page, template);

                    if (!isLast) {
                        const ok = await submitFormAndAddNew(page, { game });
                        if (!ok) {
                            await reportFailed(template.template_id, "submitFormAndAddNew failed", {
                                template_title: template.Title,
                            }, userId);
                            console.log("⚠️  Stopping this game's session after submit failure");
                            break;
                        }
                    } else {
                        await submitForm(page);
                        await page.waitForTimeout(5000);
                    }

                    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
                    await reportSuccess(template.template_id, {
                        template_title: template.Title,
                        game,
                        elapsed_seconds: elapsed,
                        runner_host: process.env.HOSTNAME ?? "local",
                    }, userId);
                    console.log(`   ✅ Success: template ${template.template_id} (${elapsed}s)`);
                } catch (error) {
                    console.error(`   ❌ Template ${template.template_id} failed:`, error.message);
                    await reportFailed(template.template_id, error.message, {
                        template_title: template.Title,
                        game,
                        stack: error.stack,
                    }, userId).catch(() => {});
                    console.log("⚠️  Stopping this game's session after unexpected error");
                    break;
                }
            }
        }

    } catch (error) {
        console.error(`❌ Fatal error for user ${email}:`, error.message);
    } finally {
        // closeBrowser persists any refreshed session tokens before closing.
        await closeBrowser(browser, context, cookieFile);
    }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Group a flat list of templates by game slug, preserving order within each group.
 * Templates without a game default to 'clash_of_clans'.
 */
function groupByGame(templates) {
    const groups = {};
    for (const t of templates) {
        const g = t.game || "clash_of_clans";
        (groups[g] ??= []).push(t);
    }
    return groups;
}

// ─── Run ─────────────────────────────────────────────────────────────────────

main().catch((error) => {
    console.error("❌ Unhandled error:", error.message);
    process.exit(1);
});
