# Chess TAT 2 Web App

This is a Node.js/Express web application for managing **Chess Time Attack Tournament 2 (TAT 2)** tournaments and playing classic, variant, multi-player, hexagonal, and mini-board chess games.

## Setup

1.  Ensure you have Node.js (`>= 20.19.0`) installed.
2.  Install dependencies:
    ```bash
    npm install
    ```

## Running the Server

Start the server using:

```bash
npm start
```

The server will run on `http://localhost:3000`.

## Features

*   **Built-In Onboarding & Theme Toggle**:
    *   Brutalist Light & Dark **🌓 Theme** toggle.
    *   Collapsible **Getting Started** 4-step live checklist and comprehensive **General Info ℹ️** reference covering Survival & Legacy modes, exact scoring/ELO formulas, shared accounts & AI levels (`-1` to `25`), custom offers/stacking/lobbies, board controls & spectating, lifecycle/theme controls, and all 6 Board Geometries & 7 Stackable Variants (with quick-jump pills and `ℹ️` rule chips in both Start Tournament and Create Game Offer).
    *   **How to Play 📖** modal covering Survival & Legacy modes, setup, custom multi-variant offers & lobbies, in-game board controls & spectating, scoring multipliers, shared All-Time Leaderboard, theme toggle, and lifecycle controls.
    *   **Guided Tutorial 🎯** interactive 7-step spotlight walkthrough covering the top bar/theme/accounts, player registration, AI bots & 2P/3P/4P minimums, tournament modes & live adjustments, making and taking offers (combos, priority, lobbies), in-game board tools & spectating, and scoring/leaderboard/full guide.
*   **Player Registration & Shared Accounts**:
    *   Register as a guest (1 human player per browser/device) or log in via **Account 👤** (shared Elo, Tourney Time, and Avg Weighted Position across TAT & TAT 2).
    *   Add AI opponents in one click with **Default Register**, or add custom bots from Level `-1` (Random) up to Level `25`.
*   **Tournament Modes & Management**:
    *   **Survival Mode**: Last player standing wins as clocks/eliminations narrow the field.
    *   **Legacy Mode**: Shared countdown tournament where players score points from wins and draws before time runs out.
    *   Configure tournament duration (hours & minutes) and allowed geometries/variants before starting, update settings mid-tournament, extend live or finished tournaments (`+5m` / `+15m`), or restore your previous roster & setup for instant rematches.
*   **Board Geometries & Variants**:
    *   **Geometries**: Standard 8×8, **4-Player (Cross)** (14×14), **3-Player Hex**, **2-Player Hex**, **6×6** (optional same-color bishops), and **4×4** (optional pawn center).
    *   **Variants**: Standard, Freestyle (Chess 960), Kung Fu Chess (real-time cooldowns, no clocks), Crazyhouse (drops), King of the Hill, Atomic Chess, **Secret Chess** (hidden pawn roles), and **Fog of War** (limited vision).
    *   Combinations can be posted via **Create Game Offer** and joined from **Open Offers**.
*   **Read-Only Spectating**:
    *   Watch any live game with full move-history browsing while resign/draw/move/secret-setup actions stay locked down and hidden information stays protected.
*   **Standings & All-Time Leaderboard**:
    *   Track live tournament standings and sort the permanent **All-Time Leaderboard 🏆** by Elo, wins, games, **Tourney Time**, and **Avg Wtd Pos**.

## How to Play

1.  Open `http://localhost:3000` in your browser.
2.  Click **Guided Tutorial 🎯** for an interactive walkthrough, or follow the **Getting Started** checklist:
    *   **Register Yourself**: Enter a guest name and click **Register** (or log in via **Account 👤** first to track permanent Elo and tournament stats).
    *   **Add Opponents (2+ Players)**: Click **Default Register** for starter AI bots, add custom **Computer Player** bots (`-1` to `25`), or have friends join from their devices.
    *   **Start Tournament**: Choose **Survival** or **Legacy**, set **Hours** and **Minutes**, pick allowed geometries/variants, and click **Start Tournament**.
    *   **Play Games & Score**: Accept a match in **Open Offers** or post one in **Create Game Offer** — your board opens automatically!
3.  Play until one survivor remains (Survival) or the clock hits `00:00` (Legacy). Use **Rematch (Same Players)**, **Continue (+15m)**, **Clear Scores**, or **Reset Tournament** to keep playing.
