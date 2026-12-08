# My Pulls

A Pokémon card collection binder. Rip a pack, point your phone at a card, and it gets identified, priced in pounds and sleeved into your binder. Sealed boxes are tracked against what you paid, so you can see whether you're up or down.

## What it does

- **Pack-opening intro**: a booster pack tears open and deals out your five most valuable cards.
- **Scan with your camera**: full-screen scanner with a card guide. Snap the card (or pick a photo), and Claude reads the name and number. The app then looks it up in TCGdex (falling back to the Pokémon TCG API) and shows matching printings with their official art and price.
- **Prices in GBP**: Cardmarket trend price converted from euros (falls back to TCGplayer in dollars). Rates come from the ECB via frankfurter.app. Re-price one card or the whole binder at any time.
- **Binder**: nine-pocket sleeves with price stickers, toggle between your photos and official art, search, filter by product or rarity, sort by value. Tap a card for a toploader view that flips between your photo and the official art, with the full price breakdown and Cardmarket / TCGplayer links.
- **Stock and spend**: each sealed product with what you paid, packs opened (+/−), what's been pulled from it and what to expect.
- **Pull report**: collection value, spend, up or down, top pulls, pulled value against cost per product, rarity counts.
- **Owner sign-in**: anyone with the link can look; only you can scan, edit and delete.

Japanese cards are looked up in TCGdex by their Japanese name; when a card has no market price, type your own estimate.

## Running it

Node 20+ and Postgres.

```
npm ci
DATABASE_URL=postgres://... ADMIN_PASSWORD=choose-one npm start
```

| Variable | |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `DB_NAME` | Optional. If set, the app creates and uses this database inside the `DATABASE_URL` server |
| `ADMIN_PASSWORD` | The password for editing |
| `SESSION_SECRET` | Signs the sign-in cookie |
| `ANTHROPIC_API_KEY` | Turns on photo identification. Without it, you search for cards by name and number |
| `ANTHROPIC_MODEL` | Optional, defaults to `claude-sonnet-5-5` |
| `POKEMONTCG_API_KEY` | Optional, raises the Pokémon TCG API rate limit |

## Deploying on Render

`render.yaml` describes the web service. It runs on Render's free plan, which sleeps after a period without visits, so the first load after a quiet spell takes a little while.
