/**
 * delete-offers.js — Delete live Game Account offers for a g2g.com account.
 *
 * The Manage offer page is always filtered to "Gaming / Game Accounts" first, so
 * offers in other services (coins, top-ups, boosting) are never touched. Add
 * --game to narrow it further to one or more games via the brand filter.
 *
 * Standalone mode (manual):
 *   node delete-offers.js <email>
 *   node delete-offers.js <email> --game=clash_of_clans
 *   node delete-offers.js <email> --game=clash_of_clans,pubg_mobile --dry-run
 *
 * API mode (driven by admin panel):
 *   node delete-offers.js --api           — run once against API queue
 *   node delete-offers.js --api --watch   — poll API every WATCH_INTERVAL_SECONDS
 *   node delete-offers.js --api --dry-run — same but don't actually delete
 *
 * Reads COOKIES_DIR, HEADLESS, SLOW_MO, G2G_BASE_URL (and LARAVEL_API_URL +
 * API_KEY for --api mode) from .env
 */

import "./env-loader.js";
import { GAME_BRANDS } from "./templates/games.js";
import {
    BASE_URL,
    HEADLESS,
    launchAuthenticated,
    closeBrowser,
} from "./utils/browser.js";
import {
    openOffersList,
    getVisibleRows,
    selectAllOnPage,
    selectRows,
    deleteSelected,
    brandNameFor,
} from "./utils/offers-list.js";
import {
    fetchPendingDeleteAll,
    reportDeleteAllComplete,
    reportDeleteAllFailed,
} from "./api-client.js";

const WATCH_INTERVAL = parseInt(process.env.WATCH_INTERVAL_SECONDS ?? "60", 10);

// Rows per page on /offers/list — only used to tell "this page is all protected"
// from "there is nothing left to page to".
const PAGE_SIZE = 20;
const MAX_ROUNDS = 200;

const args     = process.argv.slice(2);
const API_MODE = args.includes("--api");
const DRY_RUN  = args.includes("--dry-run");
const WATCH    = args.includes("--watch");
const email    = !API_MODE ? args.find((a) => !a.startsWith("--")) : null;
const CLI_GAMES = parseGames(args);

// ─── Helpers ──────────────────────────────────────────────────────────────────

function ts() {
    return new Date().toLocaleTimeString();
}

function elapsed(start) {
    return `${((Date.now() - start) / 1000).toFixed(1)}s`;
}

function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

/** --game=clash_of_clans,pubg_mobile (repeatable) → validated slugs. */
function parseGames(argv) {
    const raw = argv
        .filter((a) => a.startsWith("--game="))
        .flatMap((a) => a.replace("--game=", "").split(","))
        .map((g) => g.trim())
        .filter(Boolean);

    const unknown = raw.filter((g) => !(g in GAME_BRANDS));
    if (unknown.length > 0) {
        console.error(`❌  Unknown game(s): ${unknown.join(", ")}`);
        console.error(`    Supported: ${Object.keys(GAME_BRANDS).join(", ")}`);
        process.exit(1);
    }
    return raw;
}

/** Games to sweep; [null] means "all brands in one pass". */
function gamesToSweep(games) {
    return games.length > 0 ? games : [null];
}

// ─── Entry point ──────────────────────────────────────────────────────────────

async function main() {
    if (API_MODE) {
        await runApiMode();
        return;
    }

    if (!email) {
        console.error("❌  Usage:");
        console.error("    node delete-offers.js <email> [--game=<slug>[,<slug>]] [--dry-run]");
        console.error("    node delete-offers.js --api [--watch] [--dry-run] [--game=<slug>]");
        console.error(`\n    Games: ${Object.keys(GAME_BRANDS).join(", ")}`);
        process.exit(1);
    }

    console.log("🗑️  G2G Offer Deleter");
    console.log(`   Account  : ${email}`);
    console.log(`   Service  : Gaming / Game Accounts`);
    console.log(`   Games    : ${CLI_GAMES.length ? CLI_GAMES.join(", ") : "all brands"}`);
    console.log(`   Headless : ${HEADLESS}`);
    if (DRY_RUN) console.log("   Mode     : DRY RUN (nothing will be deleted)\n");

    const { browser, context, page, cookieFile, loggedIn } = await launchAuthenticated(email);

    try {
        if (!loggedIn) {
            console.error("❌  Authentication failed. Exiting.");
            return;
        }

        const totalDeleted = await deleteAllOffers(page, { games: CLI_GAMES });

        if (DRY_RUN) {
            console.log("\n✅  Dry run complete — no offers were deleted.");
        } else {
            console.log(`\n✅  Done! Removed ${totalDeleted} offer(s) for ${email}`);
        }
    } catch (err) {
        console.error("\n❌  Fatal error:", err.message);
    } finally {
        await closeBrowser(browser, context, cookieFile);
    }
}

// ─── Core deletion loop ───────────────────────────────────────────────────────

/**
 * Delete every Game Account offer, optionally limited to some games and
 * skipping protected titles.
 *
 * @param {import('playwright').Page} page
 * @param {{permanentTitles?: string[], games?: string[]}} opts
 */
async function deleteAllOffers(page, opts = {}) {
    const { permanentTitles = [], games = [] } = opts;

    const permanentSet = new Set(
        permanentTitles.map((t) => t.toLowerCase().trim().substring(0, 50))
    );

    if (permanentTitles.length > 0) {
        console.log(`\n    🛡️  Protected titles (${permanentTitles.length}):`);
        permanentTitles.forEach((t) => console.log(`          • ${t}`));
    }

    let totalDeleted = 0;
    for (const game of gamesToSweep(games)) {
        totalDeleted += await deleteForGame(page, game, permanentSet);
    }
    return totalDeleted;
}

/**
 * Sweep one brand filter (or all brands when `game` is null) until the filtered
 * list is empty or nothing deletable is left.
 */
async function deleteForGame(page, game, permanentSet) {
    const label = game ? brandNameFor(game) : "All brands";
    console.log("\n" + "─".repeat(60));
    console.log(`\n🎮  ${label}`);

    let deleted = 0;
    let pageNum = 1;
    let totalBeforeDelete = null;
    let stagnantRounds = 0;

    for (let round = 1; round <= MAX_ROUNDS; round++) {
        const roundStart = Date.now();
        console.log(`\n🔄  Round ${round}  [${ts()}]${pageNum > 1 ? `  (page ${pageNum})` : ""}`);

        const { ok, total, rowCount } = await openOffersList(page, {
            baseUrl: BASE_URL,
            game,
            pageNum,
        });

        if (!ok) {
            console.log("    ❌  Could not open the filtered offer list. Stopping.");
            break;
        }

        console.log(`    📊  Offers remaining: ${total}`);

        if (total === 0) {
            console.log("    ✅  No more offers to delete.");
            break;
        }

        if (rowCount === 0) {
            // Paged past the end after deletions — restart from page 1.
            if (pageNum > 1) { pageNum = 1; continue; }
            console.log("    ⚠️   List reports offers but shows no rows. Stopping.");
            break;
        }

        // A delete happened last round but the total didn't move — bail out
        // rather than spin.
        if (totalBeforeDelete !== null && total >= totalBeforeDelete) {
            if (++stagnantRounds >= 2) {
                console.log("    ⚠️   No progress since last round. Stopping.");
                break;
            }
        } else {
            stagnantRounds = 0;
        }

        // ── Pick the rows to remove ──────────────────────────────────────────
        const rows = await getVisibleRows(page);
        const deletable = permanentSet.size
            ? rows.filter((r) => !permanentSet.has(r.title.toLowerCase().trim().substring(0, 50)))
            : rows;

        if (deletable.length === 0) {
            const seen = (pageNum - 1) * PAGE_SIZE + rows.length;
            if (seen < total) {
                console.log(`    🛡️   Page ${pageNum} is all protected — checking the next page`);
                pageNum++;
                continue;
            }
            console.log(`    ✅  Remaining ${total} offer(s) are all protected — done.`);
            break;
        }

        if (permanentSet.size) {
            const skipped = rows.length - deletable.length;
            if (skipped > 0) console.log(`    🛡️   Skipping ${skipped} protected offer(s) on this page`);
        }

        if (DRY_RUN) {
            console.log(`    ℹ️   Dry run — would delete ${deletable.length} of ${total} offer(s):`);
            deletable.slice(0, 5).forEach((r) => console.log(`          • ${r.title.slice(0, 70)}`));
            if (deletable.length > 5) console.log(`          … and ${deletable.length - 5} more`);
            break;
        }

        // ── Select ───────────────────────────────────────────────────────────
        const selectedAll = deletable.length === rows.length;
        const selected = selectedAll
            ? (await selectAllOnPage(page)) ? rows.length : 0
            : await selectRows(page, deletable.map((r) => r.index));

        if (selected === 0) {
            console.log("    ⚠️   Nothing could be selected. Stopping.");
            break;
        }

        // ── Delete ───────────────────────────────────────────────────────────
        totalBeforeDelete = total;
        const { ok: deletedOk, count } = await deleteSelected(page);
        if (!deletedOk) {
            console.log("    ❌  Deletion failed. Stopping.");
            break;
        }

        const removed = count ?? selected;
        deleted += removed;
        pageNum = 1;
        console.log(`    🗑️   Deleted ${removed} offer(s) [${elapsed(roundStart)}]`);
    }

    if (deleted > 0) console.log(`\n    Σ  ${label}: ${deleted} offer(s) removed`);
    return deleted;
}

// ─── API mode ─────────────────────────────────────────────────────────────────

async function runApiMode() {
    console.log("🗑️  G2G Delete-All Runner (API mode)");
    console.log(`   API URL  : ${process.env.LARAVEL_API_URL}`);
    console.log(`   Service  : Gaming / Game Accounts`);
    console.log(`   Games    : ${CLI_GAMES.length ? CLI_GAMES.join(", ") : "per account (all brands unless the API says otherwise)"}`);
    console.log(`   Headless : ${HEADLESS}`);
    if (DRY_RUN) console.log("   Mode     : DRY RUN");

    if (WATCH) {
        console.log(`\n👀 Watch mode — polling every ${WATCH_INTERVAL}s\n`);
        while (true) {
            await runApiOnce();
            console.log(`\n⏳ Next check in ${WATCH_INTERVAL}s...`);
            await delay(WATCH_INTERVAL * 1000);
        }
    } else {
        await runApiOnce();
    }
}

async function runApiOnce() {
    console.log(`\n[${ts()}] Fetching pending delete-all accounts...`);

    let data;
    try {
        data = await fetchPendingDeleteAll();
    } catch (err) {
        console.error("❌ Failed to fetch pending delete-all:", err.message);
        return;
    }

    const { users = [] } = data;
    if (users.length === 0) {
        console.log("ℹ️  No accounts queued for delete-all.");
        return;
    }

    console.log(`📋 Found ${users.length} account(s) to delete-all`);

    for (const user of users) {
        await runApiUserDelete(user);
    }

    console.log("\n✅ Run complete.");
}

async function runApiUserDelete(user) {
    const {
        user_id,
        email: acctEmail,
        password,
        permanent_titles: permanentTitles = [],
    } = user;

    // The API may pin the sweep to specific games; otherwise fall back to --game,
    // and finally to every brand.
    const apiGames = [user.game, ...(user.games ?? [])].filter((g) => g && g in GAME_BRANDS);
    const games = apiGames.length > 0 ? apiGames : CLI_GAMES;

    console.log(`\n👤 Processing: ${acctEmail}`);
    console.log(`   Games: ${games.length ? games.join(", ") : "all brands"}`);
    if (permanentTitles.length > 0) {
        console.log(`   🛡️  ${permanentTitles.length} permanent offer(s) will be skipped`);
    }

    let browser = null;
    let context = null;
    let cookieFile = null;

    try {
        const session = await launchAuthenticated(acctEmail, { password });
        browser = session.browser;
        context = session.context;
        cookieFile = session.cookieFile;

        if (!session.loggedIn) {
            console.error(`❌ Auth failed for ${acctEmail}`);
            await reportDeleteAllFailed(user_id, "Authentication failed").catch(() => {});
            return;
        }

        const totalDeleted = await deleteAllOffers(session.page, { permanentTitles, games });

        if (DRY_RUN) {
            console.log(`\n   ℹ️  Dry run — no offers deleted.`);
        } else {
            console.log(`\n   ✅ Deleted ${totalDeleted} offer(s)`);
            await reportDeleteAllComplete(user_id, {
                deleted_count:   totalDeleted,
                permanent_count: permanentTitles.length,
                games:           games.length ? games.join(",") : "all",
                runner_host:     process.env.HOSTNAME ?? "local",
            });
        }
    } catch (err) {
        console.error(`❌ Fatal error for ${acctEmail}:`, err.message);
        await reportDeleteAllFailed(user_id, err.message).catch(() => {});
    } finally {
        await closeBrowser(browser, context, cookieFile);
    }
}

// ─── Run ──────────────────────────────────────────────────────────────────────

main().catch((err) => {
    console.error("❌  Unhandled error:", err.message);
    process.exit(1);
});
