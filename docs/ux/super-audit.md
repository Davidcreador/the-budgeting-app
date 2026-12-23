# Súper: what is confusing today

Done on 22 Dec 2026 on the app as it is live now, before changing anything. The real app was opened in Chrome at
phone size (390×844) and used as David and as Pau: with nothing written, with a usual list of 12 products,
with a purchase untouched, half done and complete, finishing it in every way, with a closed month, and without
signal. Pictures are in `super-audit/`.

**In one sentence:** the app opens a purchase by itself every time someone looks at Súper, so there is always one
"pending" that nobody asked for, and everything else (names, totals, which payment it belongs to) hangs from it.

## Findings, most serious first

### 1. There is always a pending purchase nobody created (the owner's complaint) · very serious
- Just opening Súper creates a purchase: before opening there were none, after opening there was one, empty,
  labelled "Compra en curso · empezó hoy 3:41 p. m." (`01-first-visit.png`).
- Right after "Terminar compra" the screen shows another one: "0 de 12", "Compra en curso"
  (`12-right-after-finishing.png`). It looks as if finishing had failed. Nothing says "done".
- Pau sees the same purchase as "en curso" and cannot tell who started it, or whether it is a real one
  (`04-pau-sees-it.png`).
- Even asking the assistant about the groceries creates one.

### 2. Only one purchase at a time, and it always brings everything · very serious
- "I need three things today" means adding them under the 12 usual products: they end up at the bottom of a list
  of 15, two screens down (`05-three-things-buried.png`). Taking the other 12 off costs 3 taps each.
- There is no way to have "the fortnight's shop" and "the birthday" at the same time.

### 3. Nothing says which payment covers it · serious
- The words "Pago 30" and "Pago 15" do not appear in Súper. The question first comes up at the very end, when
  finishing (`11-finish.png`).
- The month screen does not mention the purchase at all (`17-month.png`), not even after it was noted on "Comida".

### 4. The total disappears, and it is not the whole truth · serious
- The figures are at the top only. Two swipes down, where one actually shops, there is no total
  (`08-scrolled-no-total.png`).
- 5 of the 15 products have no price (Sal, Bananos, Queque, Candelas, Hielo) and "Estimado ₡48.400" does not say so
  (`07-half-ticked.png`). That purchase was then paid at ₡61.850.

### 5. A second shop from the same "Comida" cannot be noted · serious
- After noting one purchase on "Comida" of the 30th, that expense counts as paid and is no longer offered. The next
  week's shop can only go to the 15th or stay out of the budget, although ₡68.150 of the plan was left.

### 6. In the store, touching a product's name leaves the list · annoying, every time
- Only the small square ticks. Touching the name, the bigger target, opens a form (`09-tap-on-name.png`).

### 7. Adding something is a trip to another screen · annoying
- Each product: open the form, fill it, save, come back (`06-add-one-off.png`). The form asks about price per unit,
  a note and "¿Para cuándo?" before one can write "hielo". It does not suggest things bought before.

### 8. The first steps lead somewhere else · confusing the first time
- On the empty screen the big button adds to "la lista de siempre", not to this purchase. After saving, one is on
  another screen with another list (`02-after-first-product.png`) and has to discover the way back.
- "La lista está vacía", "Lista de siempre" and "Compra en curso" are three different things on one small screen.

### 9. Finishing with a closed month does not explain itself · confusing, rare
- When the month is closed the only choice left is "No anotar", without a word about why
  (`13-finish-closed-month.png`). Before that comes the full list of what was not bought, so the question about the
  money is far down.

### 10. Without signal the screen says two opposite things · confusing, rare
- The notice above says "Solo lectura… No se guarda nada"; the one below says the ticks are saved and will be sent.
  The second is the true one (`18-offline.png`). "Terminar compra" is still offered and is then refused.

### 11. Past purchases have no name · minor
- They are listed by date and time only (`14-past-trips.png`), and one cannot be used again for a new purchase. The
  detail itself is good (`15-past-trip.png`).

### 12. The word "lista" already means "done" in the notes · minor
- "1 pendiente · 1 lista" under a shopping list reads as "one list" (`16-notes.png`). It gets worse with several lists.

## What already works and should stay
- "Lista de siempre" as a name and as an idea; the owner uses it himself. What is wrong is that it is copied by itself.
- What is in the cart moves below, dimmed, with who took it (`07-half-ticked.png`, `10-all-ticked.png`).
- Quantity × price per unit; notes on a product; ticking without signal; noting on "Comida" with what was really paid.

## How many taps the usual jobs take today
A tap is any touch on the screen; typing is not counted. Starting from the Mes screen, with a usual list of 12.

| Job | Taps today | What happens |
| --- | --- | --- |
| "I need to buy three things today" | 10 | and they are mixed with 12 products that are not needed |
| "The weekly shop": have the list ready | 1 | because it is always there, wanted or not |
| "What did we buy last time" | 3 | the link is at the very bottom, after the whole list |
| "How much will this cost" | 1 | without saying that some products have no price; gone when scrolling |
| "Which payment covers this" | – | cannot be answered |
| Finish and note it on "Comida" | 4 | one more scroll on a long list |

Not possible to try here: two real phones at once (the test version does not pass grocery changes between people,
the live one does), and a real store without signal (the lost connection was simulated).
