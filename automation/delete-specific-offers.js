/**
 * delete-specific-offers.js — Delete specific g2g.com offers by title.
 *
 * The Manage offer page is always filtered to "Gaming / Game Accounts", and to a
 * single game's brand when --game is given, so the pages walked only ever hold
 * candidate rows.
 *
 * Standalone manual mode:
 *   node delete-specific-offers.js <email> <title> [<price>]
 *   node delete-specific-offers.js <email> --file offers.json
 *   node delete-specific-offers.js <email> --game=clash_of_clans --file offers.json
 *   node delete-specific-offers.js <email> --dry-run <title>
 *
 * API mode — fetch non-permanent offers for an account and delete them all:
 *   node delete-specific-offers.js --api --user-id=<id> <email>
 *   node delete-specific-offers.js --api --user-id=<id> <email> --game=pubg_mobile
 *   node delete-specific-offers.js --api --user-id=<id> <email> --dry-run
 *
 * offers.json format:
 *   [{ "title": "My Offer Title", "price": "4.99", "game": "clash_of_clans" }, ...]
 *
 * Reads COOKIES_DIR, HEADLESS, SLOW_MO, G2G_BASE_URL (and LARAVEL_API_URL +
 * API_KEY for --api mode) from .env
 */

import "./env-loader.js";
import fs from "fs";
import { GAME_BRANDS } from "./templates/games.js";
import { BASE_URL, HEADLESS, launchAuthenticated, closeBrowser } from "./utils/browser.js";
import {
    openOffersList,
    getVisibleRows,
    selectAllOnPage,
    selectRows,
    deleteSelected,
    brandNameFor,
} from "./utils/offers-list.js";
import { fetchNonPermanentOffers } from "./api-client.js";

const PAGE_SIZE  = 20;
const MAX_PASSES = 200;

const args     = process.argv.slice(2);
const DRY_RUN  = args.includes("--dry-run");
const API_MODE = args.includes("--api");
const email    = args.find((a) => !a.startsWith("--"));

const userIdArg = args.find((a) => a.startsWith("--user-id="));
const userId    = userIdArg ? parseInt(userIdArg.replace("--user-id=", ""), 10) : null;

const CLI_GAMES = parseGames(args);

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

// ─── Entry point ──────────────────────────────────────────────────────────────

async function main() {
    if (API_MODE) {
        if (!userId || !email) {
            console.error("❌  API mode requires: --user-id=<id> <email>");
            process.exit(1);
        }
        await runApiMode();
        return;
    }

    if (!email) {
        console.error("Usage: node delete-specific-offers.js <email> <title> [<price>]");
        console.error("       node delete-specific-offers.js <email> --file offers.json [--game=<slug>]");
        console.error("       node delete-specific-offers.js --api --user-id=<id> <email> [--game=<slug>]");
        console.error(`\n       Games: ${Object.keys(GAME_BRANDS).join(", ")}`);
        process.exit(1);
    }

    const targets = resolveTargets(args);
    if (targets.length === 0) {
        console.error("❌  No offer titles specified. Pass a title or --file <json>.");
        process.exit(1);
    }

    await runStandaloneMode(email, targets);
}

// ─── Standalone mode ──────────────────────────────────────────────────────────

async function runStandaloneMode(acctEmail, targets) {
    console.log("🗑️  G2G Specific Offer Deleter (standalone)");
    console.log(`   Account  : ${acctEmail}`);
    console.log(`   Targets  : ${targets.length} offer(s)`);
    console.log(`   Service  : Gaming / Game Accounts`);
    console.log(`   Headless : ${HEADLESS}`);
    if (DRY_RUN) console.log("   Mode     : DRY RUN\n");
    targets.slice(0, 20).forEach((t, i) =>
        console.log(`   ${i + 1}. "${t.title}"${t.price ? ` @ ${t.price}` : ""}`)
    );

    const { browser, context, page, cookieFile, loggedIn } = await launchAuthenticated(acctEmail);
    try {
        if (!loggedIn) { console.error("❌  Authentication failed."); return; }

        const { deleted, skipped } = await deleteTargets(page, targets);
        console.log(`\n✅  Done — deleted: ${deleted}, skipped/not found: ${skipped}`);
    } catch (err) {
        console.error("\n❌  Fatal error:", err.message);
    } finally {
        await closeBrowser(browser, context, cookieFile);
    }
}

// ─── API mode ─────────────────────────────────────────────────────────────────

async function runApiMode() {
    console.log("🛡️  G2G Delete Non-Permanent Offers (API mode)");
    console.log(`   Account  : ${email} (id: ${userId})`);
    console.log(`   Service  : Gaming / Game Accounts`);
    console.log(`   Headless : ${HEADLESS}`);
    if (DRY_RUN) console.log("   Mode     : DRY RUN\n");

    console.log("\n📡  Fetching non-permanent offers from API...");
    let data;
    try {
        data = await fetchNonPermanentOffers(userId);
    } catch (err) {
        console.error("❌  Failed to fetch non-permanent offers:", err.message);
        process.exit(1);
    }

    const targets = data.offers ?? [];
    if (targets.length === 0) {
        console.log("ℹ️  No non-permanent offers found for this account — nothing to delete.");
        return;
    }

    console.log(`📋  Found ${targets.length} non-permanent offer(s) to delete:`);
    targets.slice(0, 20).forEach((t, i) =>
        console.log(`    ${i + 1}. "${t.title}"${t.price ? ` @ ${t.price}` : ""}`)
    );
    if (targets.length > 20) console.log(`    ... and ${targets.length - 20} more`);

    if (DRY_RUN) {
        console.log("\nℹ️  Dry run — would delete the above offers. Exiting.");
        return;
    }

    const { browser, context, page, cookieFile, loggedIn } = await launchAuthenticated(email);
    try {
        if (!loggedIn) {
            console.error(`❌  Auth failed for ${email}`);
            return;
        }

        const { deleted, skipped } = await deleteTargets(page, targets);
        console.log(`\n✅  Done — deleted: ${deleted} · skipped/not found: ${skipped}`);
    } catch (err) {
        console.error(`❌  Fatal error:`, err.message);
    } finally {
        await closeBrowser(browser, context, cookieFile);
    }
}

// ─── Core: batch-delete a list of offer targets ───────────────────────────────
//
// Targets are grouped by game so each group runs against a brand-filtered list —
// far fewer pages to walk than the unfiltered table. Within a group: walk the
// pages, select every matching row on a page, bulk-delete, then re-open the list
// (deleting reflows the table, so the page must be re-read). A pass that deletes
// nothing ends the group.

async function deleteTargets(page, targets) {
    const groups = groupByGame(targets);
    let deleted = 0;

    for (const [game, groupTargets] of groups) {
        const label = game ? brandNameFor(game) : "All brands";
        console.log("\n" + "─".repeat(60));
        console.log(`\n🎮  ${label} — ${groupTargets.length} target(s)`);
        deleted += await deleteGroup(page, game, groupTargets);
    }

    return { deleted, skipped: Math.max(0, targets.length - deleted) };
}

/** Group targets by their `game` field; targets without one share a null group. */
function groupByGame(targets) {
    const groups = new Map();
    for (const t of targets) {
        const game = t.game && t.game in GAME_BRANDS
            ? t.game
            : CLI_GAMES.length === 1 ? CLI_GAMES[0] : null;
        if (!groups.has(game)) groups.set(game, []);
        groups.get(game).push(t);
    }

    // --game with several slugs and targets that don't name one: sweep each game.
    if (groups.size === 1 && groups.has(null) && CLI_GAMES.length > 1) {
        const all = groups.get(null);
        groups.delete(null);
        for (const g of CLI_GAMES) groups.set(g, all);
    }

    return groups;
}

async function deleteGroup(page, game, targets) {
    const matchers = targets.map((t) => ({
        prefix: t.title.toLowerCase().trim().substring(0, 50),
        price:  t.price != null && t.price !== "" ? parseFloat(t.price) : null,
        title:  t.title,
    }));

    let deleted = 0;

    for (let pass = 1; pass <= MAX_PASSES; pass++) {
        let pageNum = 1;
        let deletedThisPass = 0;

        // Walk pages until something is deleted (then restart) or we run out.
        for (let guard = 0; guard < 100; guard++) {
            const { ok, total, rowCount } = await openOffersList(page, {
                baseUrl: BASE_URL,
                game,
                pageNum,
            });

            if (!ok) {
                console.log("   ❌  Could not open the filtered offer list.");
                return deleted;
            }
            if (total === 0 || rowCount === 0) break;

            const rows = await getVisibleRows(page);
            const matches = rows.filter((row) => matchRow(row, matchers));

            if (matches.length === 0) {
                const seen = (pageNum - 1) * PAGE_SIZE + rows.length;
                if (seen >= total) break;      // no more pages
                pageNum++;
                continue;
            }

            console.log(`   ✅  Page ${pageNum}: ${matches.length} match(es) of ${rows.length} row(s)`);
            matches.slice(0, 5).forEach((r) => console.log(`      – "${r.title.slice(0, 70)}"`));
            if (matches.length > 5) console.log(`      … and ${matches.length - 5} more`);

            if (DRY_RUN) {
                console.log("   ℹ️  Dry run — skipping deletion.");
                deleted += matches.length;
                const seen = (pageNum - 1) * PAGE_SIZE + rows.length;
                if (seen >= total) break;
                pageNum++;
                continue;
            }

            const selected = matches.length === rows.length
                ? (await selectAllOnPage(page)) ? rows.length : 0
                : await selectRows(page, matches.map((r) => r.index));

            if (selected === 0) {
                console.log("   ⚠️   Nothing could be selected on this page.");
                break;
            }

            const { ok: delOk, count } = await deleteSelected(page);
            if (!delOk) {
                console.log("   ❌  Deletion failed.");
                return deleted;
            }

            const removed = count ?? selected;
            deleted += removed;
            deletedThisPass += removed;
            console.log(`   🗑️   Deleted ${removed} offer(s)  (running total: ${deleted})`);

            // The table reflowed — start the next pass from page 1.
            break;
        }

        if (DRY_RUN || deletedThisPass === 0) break;
    }

    return deleted;
}

/** A row matches when its title starts with a target prefix and the price agrees. */
function matchRow(row, matchers) {
    const title = row.title.toLowerCase().trim();
    const hit = matchers.find((m) => title.includes(m.prefix));
    if (!hit) return false;
    if (hit.price === null || row.price === null) return true;
    return Math.abs(row.price - hit.price) <= 0.01;
}

// ─── Misc helpers ─────────────────────────────────────────────────────────────

function resolveTargets(argv) {
    const fileFlag = argv.indexOf("--file");
    if (fileFlag !== -1 && argv[fileFlag + 1]) {
        return JSON.parse(fs.readFileSync(argv[fileFlag + 1], "utf8"));
    }

    const nonFlags = argv.filter((a) => !a.startsWith("--") && a !== email);
    if (nonFlags.length === 0) return [];

    return [{ title: nonFlags[0], price: nonFlags[1] ?? null }];
}

// ─── Run ──────────────────────────────────────────────────────────────────────

main().catch((err) => {
    console.error("❌  Unhandled error:", err.message);
    process.exit(1);
});
