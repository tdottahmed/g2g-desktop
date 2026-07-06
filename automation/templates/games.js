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
