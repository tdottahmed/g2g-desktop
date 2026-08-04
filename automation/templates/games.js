/**
 * Per-game configuration for g2g.com automation.
 *
 * GAME_BRANDS       — the exact brand name to search on g2g.com when selecting a game.
 *                     Verify these against the g2g.com "Select brand" dropdown if a game
 *                     fails to be found.
 *
 * GAME_FIELD_SPECS  — ordered list of game_data fields for each game.
 *                     Order must match the order fields appear on the g2g.com form.
 *                     type: 'dropdown' → uses the g2g select-with-filter widget
 *                     type: 'text'     → uses a plain Quasar text/number input
 *
 *                     NOTE: Field labels are for logging only; fields are located by
 *                     their position in the form section (not by label text).
 */

export const GAME_BRANDS = {
    clash_of_clans:     'Clash of Clans (Global)',
    brawl_stars:        'BS',
    clash_royale:       'Clash Royale',
    hay_day:            'Hay Day (Global)',
    mobile_legends:     'Mobile Legends',
    call_of_duty_mobile: 'Call of Duty Mobile',
    pubg_mobile:        'PUBG Mobile',
};

/**
 * g2g category id for the "Gaming ▸ Game Accounts" service.
 * Used as ?cat_id= on /offers/list so the Manage offer page is always filtered
 * to game accounts — the same filter the UI applies when you pick the service.
 */
export const GAME_ACCOUNTS_CAT_ID = '4a5ede9e-be38-4ca2-b3a9-253cc8274ebe';

/**
 * g2g brand ids, used as ?brand_id= on /offers/list to filter by game without
 * touching the dropdown. Read off the /offers/create URL after picking each
 * brand on the sell page — re-resolve the same way if g2g ever renumbers them.
 * Games missing here still work: the brand is picked through the UI instead.
 */
export const GAME_BRAND_IDS = {
    clash_of_clans:      'lgc_game_19955',
    brawl_stars:         'lgc_game_24333',
    clash_royale:        'lgc_game_23420',
    hay_day:             'lgc_game_20347',
    mobile_legends:      'lgc_game_23957',
    call_of_duty_mobile: 'lgc_game_26644',
    pubg_mobile:         'lgc_game_24937',
};

export const GAME_FIELD_SPECS = {
    clash_of_clans: [
        { key: 'th_level',       label: 'Town Hall Level', type: 'dropdown' },
        { key: 'king_level',     label: 'King Level',      type: 'dropdown' },
        { key: 'queen_level',    label: 'Queen Level',     type: 'dropdown' },
        { key: 'warden_level',   label: 'Warden Level',   type: 'dropdown' },
        { key: 'champion_level', label: 'Champion Level', type: 'dropdown' },
    ],
    brawl_stars: [
        { key: 'platform', label: 'Platform', type: 'dropdown' },
        { key: 'trophies', label: 'Trophies', type: 'dropdown' },
        { key: 'brawlers', label: 'Brawlers', type: 'dropdown' },
        { key: 'skins',    label: 'Skins',    type: 'dropdown' },
    ],
    clash_royale: [
        { key: 'king_level',     label: 'King Level',      type: 'dropdown' },
        { key: 'arena',          label: 'Arena',           type: 'dropdown' },
        { key: 'level_16_cards', label: 'Level 16 Cards', type: 'dropdown' },
        { key: 'level_15_cards', label: 'Level 15 Cards', type: 'dropdown' },
        { key: 'level_14_cards', label: 'Level 14 Cards', type: 'dropdown' },
    ],
    hay_day: [
        { key: 'platform', label: 'Platform', type: 'dropdown' },
    ],
    mobile_legends: [
        { key: 'platform', label: 'Platform', type: 'dropdown' },
        { key: 'rank',     label: 'Rank',     type: 'dropdown' },
        { key: 'heroes',   label: 'Heroes',   type: 'dropdown' },
        { key: 'skins',    label: 'Skins',    type: 'dropdown' },
    ],
    call_of_duty_mobile: [
        { key: 'platform', label: 'Platform', type: 'dropdown' },
        { key: 'rank',     label: 'Rank',     type: 'dropdown' },
    ],
    pubg_mobile: [
        { key: 'rank',          label: 'Rank',          type: 'dropdown' },
        { key: 'mythic_skins',  label: 'Mythic Skins',  type: 'dropdown' },
        { key: 'lab_weapons',   label: 'Lab Weapons',   type: 'dropdown' },
    ],
};
