# Order builder, taco tally, prep ticket and grill queue: design brief

> **Status (2026-12-06): implemented.** This brief records the ordering rules and layout intent for Madres Order Pad, which was forked from Fiona's Order Pad (an ice cream order pad). Where it and the code differ, the code and [README](../README.md) are authoritative. Fiona's reference screens (`screens/*.dc.html`) and its token bundle were removed in the fork; only `tokens/tokens.css` remains, and the app imports it at runtime.

Staff take each customer's order on a phone or tablet, the station prints a preparation ticket for the grill, and a second screen, **On the Grill**, shows which orders are still open. The goal is the same as Fiona's: replace handwritten orders with a fixed, repeatable format that a cook can read at a glance.

## Ordering rules (source of truth)

- An **order** is 1–20 **plates**. A new order starts with one empty plate, and an order with one plate never mentions plates anywhere: not in the builder, not on the ticket, not in the queue.
- A **plate** holds **taco lines** and its own **sides**. Plates exist so one ticket can say "these 2 tacos go together with onions, these 3 go on another plate with nothing".
- A **taco line** is one protein, the toppings left off (`without`, omitted when none) and a quantity of 1–50. A protein and topping combination appears at most once per plate: adding more of it adds to that line, and the same protein with different toppings is another line. Lines on different plates never merge.
- **Proteins** come from the menu (seeded Asada, Chicken, Chorizo, Adobada). Exactly one per line; nothing is preselected.
- **Sides** come from the menu (seeded Grilled onions, Grilled peppers). Any combination, including none, per plate. Sides modify the whole plate, never an individual taco.
- **Toppings** are fixed in code: Cilantro, Cabbage and Onion, which every taco gets by default. Tickets store only exceptions. Every printed line says what to do: a small, regular-weight `CON TODO` (`defaultToppings` in `format.ts`) for the default, or a larger bold exception in English: `NO ONION`, `NO CILANTRO, NO CABBAGE`, or `PLAIN` when all three are left off. Exceptions name what to leave off rather than listing what goes on, so the cook never has to compare against the full three. The builder and the queue show only exceptions. Names in `without` are checked for shape only, so a topping retired later still parses.
- An order holds at most 30 taco lines and 100 tacos, and every printed plate has at least one taco. Empty plates are dropped when printing. The ticket must also fit the receipt limits (300 text lines, 2000 mm, with REPRINT space reserved).
- Lines print in menu order within each plate, and sides in menu order. Plates print in the order they were made.
- Moving a line to another plate merges it with that plate's line of the same protein, and the tacos take that plate's sides.
- **Customer name** is optional (≤ 80 printable characters). A blank name becomes **Order #0043**, from the number the service assigns at print. Before printing, the builder says “Left blank, the ticket uses the order number.” There are no themed or generated names.

## Domain (`src/lib/tickets/`)

```ts
interface TacoLine { protein: string; quantity: number }
interface Plate { lines: TacoLine[]; sides: string[] }
interface LineEditor { protein: string | ''; quantity: number }
interface OrderTicket {
  schema: 2; id; createdAt; reference; customerName?; displayName; plates: Plate[];
}
interface OrderDraft {
  name; reference?; plates: Plate[]; activePlate: number; editor: LineEditor;
  editing?: { plate: number; line: number }; submittedTicketId?;
}
```

The builder no longer uses the draft editor: `addTaco` adds one taco of a protein straight to the **active plate** (merging with its line), and `changeLineQuantity` steps a saved line between 1 and 50. Sides change the active plate immediately too. `editor` and `editing` stay in the draft shape so older saved drafts still parse: `addTaco` saves a complete editor line before adding (and drops an unfinished edit), and `prepareDraftForPrint` still includes a complete editor line and drops empty plates.

## Taco tally

Totals come first, breakdowns on request.

- **This order:** tacos in the draft, plus “· N plates” when there is more than one. It is the page's `aria-live` total.
- **Today:** tacos the station has sent since 04:00 host-local time (`GET /api/tally`), so a late night stays on one day. It counts each order once, from its `submitted` event; reprints, Done and Undo never change it. It refreshes every 10 seconds and after each accepted print, shows “—” while unavailable and never blocks ordering.
- Each total is a button (`aria-expanded`) that opens a row of per-protein chips beneath the bar, largest first. Only one breakdown is open at a time, and the choice is transient view state.

## The prep ticket (`formatTicket`, `prepTicketLayout`)

576 px wide (72 mm at 8 px/mm), rendered to PDF by the service.

1. Header: `PREP TICKET` and the date and time, a large `#0043`, and the customer name. A blank name skips the name line, so the number never prints twice.
2. Totals box: `7 TACOS | 3 PLATES` (just `7 TACOS` for one plate), with the per-protein counts beneath (`3 ASADA · 1 CHORIZO · 1 CHICKEN · 2 ADOBADA`).
3. One block per plate. With more than one plate, each starts with an inverse bar `PLATE 1 OF 3 · 3 TACOS` and plates are separated by a rule. Each block has a sides row (`SIDES  GRILLED ONIONS + GRILLED PEPPERS`, or `NO SIDES`) and then one row per line: a black quantity tag and the protein in large capitals (`[2] ASADA`). The text preview in Order tools uses `SIDES: Grilled onions, Grilled peppers` and `2 x Asada`.
4. `END OF TICKET` and the ticket ID.

Reprints add the inverse **REPRINT** banner at the top. Physical output must be checked on the printer (see the acceptance checklist in [docs/linux-printing.md](../docs/linux-printing.md)).

## Order builder (`src/routes/+page.svelte`)

Top to bottom on a phone: header (order number or **New order**, reprint, access menu), the sticky **tally bar**, the editor, **Tacos on this order**, the name field, Order tools and the footer actions. Below 760 px the page renders the order list and then the name field inside the editor pane, after the protein buttons, so tapping proteins never pushes them down; from 760 px the order list fills a full-height right rail and the name field stays pinned above **Customer copy** and **Print order** in the footer so it never scrolls out of sight. The name is the final step before printing at every size. Its first letter is capitalized as it is typed (and phone keyboards start with Shift on); the rest is kept as typed. It moves in the DOM rather than with CSS, so reading and focus order match the screen.

- **Plate strip:** pill buttons `Plate 1 · 2`, `Plate 2 · 3` (`aria-pressed` on the active plate) at the top of the card, shown only once there are two or more plates.
- **Protein:** large tactile tile buttons first in the card, 2 columns (4 at 1100 px and wider), at least 68 px tall on phones and taller on tablets, under “Protein · Each tap adds one taco”. Each tap adds one standard (all-toppings) taco to the active plate and closes any open inline toppings drawer; a brown badge (hidden from screen readers, so the accessible name stays the protein) shows that protein's total count on the plate. A protein is disabled at 50 on the plate, or when the order has 30 lines and the protein is not on the plate yet. Off-menu proteins already on the active plate stay listed.
- **Toppings (inline per line and whole plate):** tapping any taco line in **Tacos on this order** expands an inline modifier drawer directly beneath that line (at most one drawer expanded at a time). Inside are three `aria-pressed` toggles that are on by default (light, ✓) and turn red and struck through (✕) when left off, plus a 1-tap **Plain** shortcut (flipping to **All toppings** once any topping is off). When the line has more than one taco, an **All N** / **Just 1** toggle lets staff apply changes to the whole line or split off a single taco (which stays expanded for any further tweaks). Above each non-empty plate’s lines, a **Plate toppings** toggle (labeled `Plate: No onion`, `Plate: Plain`, or `Plate: Mixed` when customized) expands a whole-plate drawer with tri-state toggles (`aria-pressed="true" | "false" | "mixed"`) that toggle one topping across every line on that plate while keeping each line’s other customizations intact, plus 1-tap **Plain** and **All toppings** for the entire plate. New protein taps still add standard all-toppings tacos.
- **Sides:** “Sides” (or “Sides for plate 2”) with “Optional · whole plate”, two-column multi-select toggles that fill brown when chosen.
- **+ New plate:** a full-width dashed button under the sides, disabled until the current plate has tacos.
- **Footer:** from 760 px, the pinned **Customer name (optional)** input, then a **Customer copy** checkbox (“Also prints a slip with the order number and name”), off by default and cleared after each accepted print, then **Print order · N tacos**. The box applies to reprints too. A customer copy is the first page of the same job, partially cut off before the prep ticket prints, so staff can hand it over at once: shop name, `CUSTOMER COPY` and the time, the large number, the name, the taco and plate count, and “Keep this slip to pick up your order”; never the build.
- **Tacos on this order:** lines grouped under each plate's heading and sides. Each line shows the protein with any exception in red beneath it (“No onion”), a **−** / count / **+** stepper (1–50, labelled “One fewer Asada” and “One more Asada, no onion”, with “ on plate 2” when there are several) and a remove button; each plate has a remove button that asks first when the plate has tacos. Names no longer on the menu keep a “ · off menu” suffix.

### Responsive layout

Layout uses `grid-template-areas` so DOM order stays reading order. Below 760 px it is one column: `header`, `tally`, `content`, `actions`. From 760 px the tally sits over the editor in the left column while the order summary and pinned footer fill a full-height right rail: `"header header" "tally order" "editor order" "editor actions"`. Touch targets are at least 44 px everywhere.

## On the Grill (`src/routes/queue/+page.svelte`)

Landscape tablet at the grill. Header metrics: open orders, **tacos to make**, oldest wait, and **tacos today** (tap for the per-protein chips). Cards, oldest first, show `#0043`, the display name, time placed and a wait badge (green under 5 minutes, yellow 5–10, red 10+). Inside a card, each plate lists its side chips (outlined, or a dashed **No sides**) and then its taco chips with a count bubble (`3 Asada`). Multi-plate orders get a `Plate 1 of 2 · 3 tacos` heading and divider per plate. **Mark #0043 done** and **Undo** are unchanged from Fiona's, as is the measured shortest-column packing.

## Look and feel

Madres branding from the `madres-web` app: the luna-brown, sol-yellow, barro-tan and talavera-white palette in `tokens/tokens.css`, Jost (400–700, self-hosted woff2), pill buttons, white 16 px cards with warm shadows, chips that fill brown-700 with cream text when selected, and a faint static marigold tile behind the page. Icons and the logo come from `madres-web` assets in `static/`.
