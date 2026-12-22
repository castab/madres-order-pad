import { describe, expect, it } from 'vitest';
import {
  addPlate,
  addTaco,
  cancelLine,
  changeLineQuantity,
  changeLineToppings,
  lineName,
  commitLine,
  draftTacos,
  draftTacosByProtein,
  draftTicket,
  editLine,
  editUnchanged,
  emptyEditor,
  hasPendingLine,
  maxPlates,
  moveLine,
  newChoices,
  newDraft,
  orderByMenu,
  parseDraft,
  plateToppingState,
  prepareDraftForPrint,
  removeLine,
  removePlate,
  selectPlate,
  setPlateToppings,
  splitLineToppings,
  togglePlateSide,
  togglePlateTopping,
  toppings,
  type OrderDraft,
  type Plate,
} from './order';
import { menuOf } from '../../../tests/helpers/menu';

const time = '2026-10-11T20:00:00.000Z';
const plate = (lines: [string, number][], sides: string[] = []): Plate => ({
  lines: lines.map(([protein, quantity]) => ({ protein, quantity })),
  sides,
});
const draft = (extra: Partial<OrderDraft> = {}): OrderDraft =>
  parseDraft({ ...newDraft(), ...extra });
const pick = (d: OrderDraft, protein: string, quantity = 1) =>
  parseDraft({ ...d, editor: { protein, quantity } });
const add = (d: OrderDraft, protein: string, quantity = 1) =>
  commitLine(pick(d, protein, quantity));

describe('taco orders built from plates of lines', () => {
  it('starts with one empty plate and an empty editor', () => {
    const d = newDraft();
    expect(d.plates).toEqual([{ lines: [], sides: [] }]);
    expect(d.activePlate).toBe(0);
    expect(d.editor).toEqual(emptyEditor());
    expect(hasPendingLine(d)).toBe(false);
    expect(Object.isFrozen(d)).toBe(true);
  });

  it('adds lines to the active plate and merges the same protein on that plate', () => {
    let d = add(newDraft(), 'Asada', 2);
    d = add(d, 'Chorizo');
    d = add(d, 'Asada', 3);
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 5 },
      { protein: 'Chorizo', quantity: 1 },
    ]);
    expect(d.editor).toEqual(emptyEditor());
    expect(draftTacos(d)).toBe(6);
  });

  it('adds one taco per tap to the active plate, merging the same protein', () => {
    let d = addTaco(newDraft(), 'Asada');
    d = addTaco(d, 'Chorizo');
    d = addTaco(d, 'Asada');
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 2 },
      { protein: 'Chorizo', quantity: 1 },
    ]);
    d = addTaco(addPlate(d), 'Asada');
    expect(d.plates[1].lines).toEqual([{ protein: 'Asada', quantity: 1 }]);
    expect(d.editor).toEqual(emptyEditor());
    expect(hasPendingLine(d)).toBe(false);
    expect(() => addTaco(add(newDraft(), 'Asada', 50), 'Asada')).toThrow(
      'at most 50 Asada',
    );
  });

  it('splits a protein into lines by toppings left off, and merges matching taps', () => {
    let d = addTaco(newDraft(), 'Asada');
    d = addTaco(d, 'Asada', ['Onion']);
    d = addTaco(d, 'Asada', ['Onion']);
    d = addTaco(d, 'Asada');
    d = addTaco(d, 'Chicken', ['Onion', 'Cilantro']);
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 2 },
      { protein: 'Asada', quantity: 2, without: ['Onion'] },
      { protein: 'Chicken', quantity: 1, without: ['Cilantro', 'Onion'] },
    ]);
    expect(lineName(d.plates[0].lines[1])).toBe('Asada, no onion');
    expect(draftTacos(d)).toBe(5);
    expect(draftTacosByProtein(d)).toEqual([
      { protein: 'Asada', count: 4 },
      { protein: 'Chicken', count: 1 },
    ]);
    // Steppers and removal act on one topping line, not the whole protein.
    d = changeLineQuantity(d, 0, 1, 1);
    expect(d.plates[0].lines[1].quantity).toBe(3);
    d = removeLine(d, 0, 0);
    expect(d.plates[0].lines.map(lineName)).toEqual([
      'Asada, no onion',
      'Chicken, no cilantro, no onion',
    ]);
    expect(() =>
      addTaco(add(newDraft(), 'Asada', 50), 'Asada', ['Onion']),
    ).not.toThrow();
  });

  it('puts the usual taco first within a protein, whatever order it was tapped', () => {
    let d = addTaco(newDraft(), 'Asada', ['Cilantro', 'Cabbage', 'Onion']);
    d = addTaco(d, 'Asada', ['Onion']);
    d = addTaco(d, 'Chicken');
    d = addTaco(d, 'Asada');
    expect(orderByMenu(d, menuOf()).plates[0].lines.map(lineName)).toEqual([
      'Asada',
      'Asada, no onion',
      'Asada, plain',
      'Chicken',
    ]);
  });

  it('a tap saves a line left in the editor and drops an unfinished edit', () => {
    const pending = addTaco(pick(newDraft(), 'Chicken', 3), 'Asada');
    expect(pending.plates[0].lines).toEqual([
      { protein: 'Chicken', quantity: 3 },
      { protein: 'Asada', quantity: 1 },
    ]);
    const saved = add(newDraft(), 'Chicken', 2);
    const edit = parseDraft({
      ...editLine(saved, 0, 0),
      editor: { protein: 'Chicken', quantity: 9 },
    });
    const tapped = addTaco(edit, 'Chicken');
    expect(tapped.plates[0].lines).toEqual([
      { protein: 'Chicken', quantity: 3 },
    ]);
    expect(tapped.editing).toBeUndefined();
    expect(() =>
      addTaco(
        parseDraft({ ...newDraft(), editor: { protein: '', quantity: 4 } }),
        'Asada',
      ),
    ).not.toThrow();
  });

  it('steps a saved line between 1 and 50 without touching other lines', () => {
    let d = add(add(newDraft(), 'Asada', 2), 'Chorizo');
    d = changeLineQuantity(d, 0, 0, 1);
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 3 },
      { protein: 'Chorizo', quantity: 1 },
    ]);
    expect(changeLineQuantity(d, 0, 1, -1)).toEqual(d);
    d = changeLineQuantity(d, 0, 0, -1);
    expect(d.plates[0].lines[0].quantity).toBe(2);
    const full = add(newDraft(), 'Asada', 50);
    expect(() => changeLineQuantity(full, 0, 0, 1)).toThrow('at most 50 Asada');
    expect(() => changeLineQuantity(d, 0, 5, 1)).toThrow('Invalid taco line');
    const submitted = parseDraft({
      ...d,
      reference: '0001',
      submittedTicketId: 'ticket',
    });
    expect(() => changeLineQuantity(submitted, 0, 0, 1)).toThrow(
      'already submitted',
    );
    expect(() => addTaco(submitted, 'Asada')).toThrow('already submitted');
  });

  it('never merges across plates', () => {
    let d = add(newDraft(), 'Asada', 2);
    d = addPlate(d);
    d = add(d, 'Asada', 3);
    expect(d.plates.map((p) => p.lines)).toEqual([
      [{ protein: 'Asada', quantity: 2 }],
      [{ protein: 'Asada', quantity: 3 }],
    ]);
  });

  it('requires a protein and keeps quantities within 1–50 per plate', () => {
    expect(() => commitLine(newDraft())).toThrow('choose a protein');
    expect(() => pick(newDraft(), 'Asada', 0)).toThrow('whole numbers');
    expect(() => pick(newDraft(), 'Asada', 51)).toThrow('whole numbers');
    const full = add(newDraft(), 'Asada', 50);
    expect(() => add(full, 'Asada', 1)).toThrow('at most 50 Asada');
    const heavy = add(addPlate(full), 'Chicken', 50);
    expect(() => add(addPlate(heavy), 'Chorizo', 1)).toThrow(
      'at most 100 tacos. Cancel the current line',
    );
  });

  it('counts the complete new line and the edited line in the tally', () => {
    const d = add(newDraft(), 'Asada', 2);
    expect(draftTacos(pick(d, 'Chorizo', 3))).toBe(5);
    expect(draftTacosByProtein(pick(d, 'Chorizo', 3))).toEqual([
      { protein: 'Asada', count: 2 },
      { protein: 'Chorizo', count: 3 },
    ]);
    // A quantity without a protein is not a taco yet.
    expect(
      draftTacos(parseDraft({ ...d, editor: { protein: '', quantity: 4 } })),
    ).toBe(2);
    const editing = parseDraft({
      ...editLine(d, 0, 0),
      editor: { protein: 'Adobada', quantity: 4 },
    });
    expect(draftTacos(editing)).toBe(4);
    expect(draftTacosByProtein(editing)).toEqual([
      { protein: 'Adobada', count: 4 },
    ]);
  });

  it('edits a saved line in place, or merges it into the same protein on its plate', () => {
    let d = add(add(newDraft(), 'Asada', 2), 'Chorizo', 1);
    d = editLine(d, 0, 1);
    expect(d.editing).toEqual({ plate: 0, line: 1 });
    expect(d.editor).toEqual({ protein: 'Chorizo', quantity: 1 });
    expect(editUnchanged(d)).toBe(true);
    d = commitLine(
      parseDraft({ ...d, editor: { protein: 'Chicken', quantity: 4 } }),
    );
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 2 },
      { protein: 'Chicken', quantity: 4 },
    ]);
    d = editLine(d, 0, 1);
    d = commitLine(
      parseDraft({ ...d, editor: { protein: 'Asada', quantity: 1 } }),
    );
    expect(d.plates[0].lines).toEqual([{ protein: 'Asada', quantity: 3 }]);
    expect(d.editing).toBeUndefined();
  });

  it('protects an unfinished new line and switches between saved edits', () => {
    const saved = add(add(newDraft(), 'Asada'), 'Chorizo');
    const pending = pick(saved, 'Adobada', 2);
    expect(editLine(pending, 0, 0)).toEqual(pending);
    const first = editLine(saved, 0, 0);
    const changed = parseDraft({
      ...first,
      editor: { protein: 'Asada', quantity: 9 },
    });
    const second = editLine(changed, 0, 1);
    expect(second.editing).toEqual({ plate: 0, line: 1 });
    expect(second.editor).toEqual({ protein: 'Chorizo', quantity: 1 });
    expect(second.plates).toEqual(saved.plates);
    expect(() => editLine(saved, 0, 5)).toThrow('Invalid taco line');
  });

  it('cancels new lines and edits without touching saved lines', () => {
    const saved = add(newDraft(), 'Asada', 2);
    expect(cancelLine(pick(saved, 'Chorizo')).plates).toEqual(saved.plates);
    const edit = parseDraft({
      ...editLine(saved, 0, 0),
      editor: { protein: 'Chicken', quantity: 7 },
    });
    const cancelled = cancelLine(edit);
    expect(cancelled.plates).toEqual(saved.plates);
    expect(cancelled.editing).toBeUndefined();
    expect(hasPendingLine(cancelled)).toBe(false);
  });

  it('removes lines and keeps the line being edited pointed at the same taco', () => {
    let d = add(add(add(newDraft(), 'Asada'), 'Chicken'), 'Chorizo');
    d = editLine(d, 0, 2);
    d = removeLine(d, 0, 0);
    expect(d.editing).toEqual({ plate: 0, line: 1 });
    expect(d.plates[0].lines[1].protein).toBe('Chorizo');
    d = removeLine(d, 0, 1);
    expect(d.editing).toBeUndefined();
    expect(d.editor).toEqual(emptyEditor());
    expect(() => removeLine(d, 0, 4)).toThrow('Invalid taco line');
  });

  it('toggles sides per plate, including on a plate with no tacos yet', () => {
    let d = togglePlateSide(newDraft(), 0, 'Grilled onions');
    expect(d.plates[0].sides).toEqual(['Grilled onions']);
    d = add(d, 'Asada');
    d = togglePlateSide(d, 0, 'Grilled peppers');
    d = addPlate(d);
    d = togglePlateSide(d, 1, 'Grilled peppers');
    expect(d.plates.map((p) => p.sides)).toEqual([
      ['Grilled onions', 'Grilled peppers'],
      ['Grilled peppers'],
    ]);
    d = togglePlateSide(d, 0, 'Grilled onions');
    expect(d.plates[0].sides).toEqual(['Grilled peppers']);
    expect(() => togglePlateSide(d, 4, 'Grilled onions')).toThrow('plate');
  });

  it('adds a plate after committing a complete new line, and refuses an empty current plate', () => {
    expect(() => addPlate(newDraft())).toThrow('Add tacos to plate 1');
    const d = addPlate(pick(newDraft(), 'Asada', 2));
    expect(d.plates).toEqual([plate([['Asada', 2]]), plate([])]);
    expect(d.activePlate).toBe(1);
    expect(d.editor).toEqual(emptyEditor());
    expect(() => addPlate(d)).toThrow('Add tacos to plate 2');
    expect(() => addPlate(editLine(d, 0, 0))).toThrow('Save or cancel');
    const many = draft({
      plates: Array(maxPlates).fill(plate([['Asada', 1]])),
      activePlate: maxPlates - 1,
    });
    expect(() => addPlate(many)).toThrow(`at most ${maxPlates} plates`);
  });

  it('selects plates, but not while a saved line is being edited', () => {
    const d = addPlate(add(newDraft(), 'Asada'));
    expect(selectPlate(d, 0).activePlate).toBe(0);
    expect(add(selectPlate(d, 0), 'Chicken').plates[0].lines).toHaveLength(2);
    const editing = editLine(d, 0, 0);
    expect(selectPlate(editing, 1).activePlate).toBe(0);
    expect(() => selectPlate(d, 3)).toThrow('Invalid plate');
  });

  it('saves a complete new line to its own plate before switching plates', () => {
    const d = addPlate(add(newDraft(), 'Asada'));
    const switched = selectPlate(pick(d, 'Chorizo', 2), 0);
    expect(switched.activePlate).toBe(0);
    expect(switched.editor).toEqual(emptyEditor());
    expect(switched.plates).toEqual([
      plate([['Asada', 1]]),
      plate([['Chorizo', 2]]),
    ]);
    // A quantity without a protein just carries over to the chosen plate.
    const partial = parseDraft({ ...d, editor: { protein: '', quantity: 3 } });
    expect(selectPlate(partial, 0).editor).toEqual({
      protein: '',
      quantity: 3,
    });
    expect(selectPlate(partial, 0).plates).toEqual(d.plates);
  });

  it('removes a plate with its lines and sides, and empties the last plate instead', () => {
    let d = togglePlateSide(add(newDraft(), 'Asada'), 0, 'Grilled onions');
    d = add(addPlate(d), 'Chorizo');
    d = add(addPlate(d), 'Chicken');
    d = editLine(d, 2, 0);
    const removed = removePlate(d, 0);
    expect(removed.plates.map((p) => p.lines[0].protein)).toEqual([
      'Chorizo',
      'Chicken',
    ]);
    expect(removed.plates.every((p) => !p.sides.length)).toBe(true);
    expect(removed.activePlate).toBe(1);
    expect(removed.editing).toEqual({ plate: 1, line: 0 });
    const dropped = removePlate(d, 2);
    expect(dropped.editing).toBeUndefined();
    expect(dropped.editor).toEqual(emptyEditor());
    expect(dropped.activePlate).toBe(1);
    const only = removePlate(
      togglePlateSide(add(newDraft(), 'Asada'), 0, 'Grilled onions'),
      0,
    );
    expect(only.plates).toEqual([{ lines: [], sides: [] }]);
    expect(only.activePlate).toBe(0);
  });

  it('moves a line to another plate, merging with the same protein there', () => {
    let d = add(add(newDraft(), 'Asada', 2), 'Chorizo');
    d = togglePlateSide(d, 0, 'Grilled onions');
    d = add(addPlate(d), 'Asada', 1);
    d = togglePlateSide(d, 1, 'Grilled peppers');
    const moved = moveLine(d, 0, 0, 1);
    expect(moved.plates).toEqual([
      plate([['Chorizo', 1]], ['Grilled onions']),
      plate([['Asada', 3]], ['Grilled peppers']),
    ]);
    expect(() => moveLine(d, 0, 0, 0)).toThrow('Invalid taco line');
    expect(() => moveLine(d, 0, 9, 1)).toThrow('Invalid taco line');
    expect(() => moveLine(editLine(d, 1, 0), 0, 0, 1)).toThrow(
      'Save or cancel',
    );
  });

  it('changes a saved line’s toppings in place and merges matching lines', () => {
    let d = addTaco(addTaco(newDraft(), 'Asada'), 'Asada');
    d = changeLineToppings(d, 0, 0, ['Onion']);
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 2, without: ['Onion'] },
    ]);
    // Changing back to an existing combination merges their quantities.
    d = addTaco(d, 'Asada');
    d = changeLineToppings(d, 0, 0, []);
    expect(d.plates[0].lines).toEqual([{ protein: 'Asada', quantity: 3 }]);
    // Splitting one taco off creates a separate line, or merges if it already exists.
    d = splitLineToppings(d, 0, 0, ['Onion']);
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 2 },
      { protein: 'Asada', quantity: 1, without: ['Onion'] },
    ]);
    d = splitLineToppings(d, 0, 0, ['Onion']);
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 1 },
      { protein: 'Asada', quantity: 2, without: ['Onion'] },
    ]);
    // Splitting the last taco on a line merges it completely.
    d = splitLineToppings(d, 0, 0, ['Onion']);
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 3, without: ['Onion'] },
    ]);
    expect(() => changeLineToppings(d, 0, 5, ['Onion'])).toThrow(
      'Invalid taco line',
    );
    expect(() => splitLineToppings(d, 0, 0, [], 0)).toThrow('whole number');
  });

  it('toggles a topping across an entire plate while preserving other line customizations', () => {
    let d = add(add(add(newDraft(), 'Asada', 2), 'Chicken', 1), 'Chorizo', 1);
    d = changeLineToppings(d, 0, 1, ['Cilantro']);
    expect(plateToppingState(d.plates[0], 'Onion')).toBe('on');
    expect(plateToppingState(d.plates[0], 'Cilantro')).toBe('mixed');
    // Leaving Onion off on the whole plate preserves Chicken's no-cilantro.
    d = togglePlateTopping(d, 0, 'Onion');
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 2, without: ['Onion'] },
      { protein: 'Chicken', quantity: 1, without: ['Cilantro', 'Onion'] },
      { protein: 'Chorizo', quantity: 1, without: ['Onion'] },
    ]);
    expect(plateToppingState(d.plates[0], 'Onion')).toBe('off');
    expect(plateToppingState(d.plates[0], 'Cilantro')).toBe('mixed');
    // Tapping a mixed topping turns it off for every line on the plate.
    d = togglePlateTopping(d, 0, 'Cilantro');
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 2, without: ['Cilantro', 'Onion'] },
      { protein: 'Chicken', quantity: 1, without: ['Cilantro', 'Onion'] },
      { protein: 'Chorizo', quantity: 1, without: ['Cilantro', 'Onion'] },
    ]);
    expect(plateToppingState(d.plates[0], 'Cilantro')).toBe('off');
    // Tapping an all-off topping restores it for every line while leaving others off.
    d = togglePlateTopping(d, 0, 'Onion');
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 2, without: ['Cilantro'] },
      { protein: 'Chicken', quantity: 1, without: ['Cilantro'] },
      { protein: 'Chorizo', quantity: 1, without: ['Cilantro'] },
    ]);
    expect(plateToppingState(d.plates[0], 'Onion')).toBe('on');
    // Adding a new taco afterwards still starts with all toppings.
    d = addTaco(d, 'Adobada');
    expect(d.plates[0].lines.at(-1)).toEqual({
      protein: 'Adobada',
      quantity: 1,
    });
    expect(plateToppingState(d.plates[0], 'Cilantro')).toBe('mixed');
    // Only the targeted plate changes in a multi-plate order.
    d = add(addPlate(d), 'Asada', 2);
    d = togglePlateTopping(d, 1, 'Onion');
    expect(plateToppingState(d.plates[1], 'Onion')).toBe('off');
    expect(plateToppingState(d.plates[0], 'Onion')).toBe('on');
  });

  it('merges duplicate lines on whole-plate topping changes and supports Plain / All toppings', () => {
    let d = add(newDraft(), 'Asada', 3);
    d = splitLineToppings(d, 0, 0, ['Onion']);
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 2 },
      { protein: 'Asada', quantity: 1, without: ['Onion'] },
    ]);
    expect(plateToppingState(d.plates[0], 'Onion')).toBe('mixed');
    // Toggling Onion on the whole plate merges both Asada lines into 3 Asada, no onion.
    d = togglePlateTopping(d, 0, 'Onion');
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 3, without: ['Onion'] },
    ]);
    // Set whole plate Plain, then back to All toppings.
    d = add(d, 'Chicken', 1);
    d = setPlateToppings(d, 0, toppings);
    expect(d.plates[0].lines).toEqual([
      {
        protein: 'Asada',
        quantity: 3,
        without: ['Cilantro', 'Cabbage', 'Onion'],
      },
      {
        protein: 'Chicken',
        quantity: 1,
        without: ['Cilantro', 'Cabbage', 'Onion'],
      },
    ]);
    d = setPlateToppings(d, 0, []);
    expect(d.plates[0].lines).toEqual([
      { protein: 'Asada', quantity: 3 },
      { protein: 'Chicken', quantity: 1 },
    ]);
    // Empty plate is a safe no-op; invalid plate or submitted order throws.
    expect(togglePlateTopping(newDraft(), 0, 'Onion')).toEqual(newDraft());
    expect(setPlateToppings(newDraft(), 0, toppings)).toEqual(newDraft());
    expect(() => togglePlateTopping(d, 5, 'Onion')).toThrow('Invalid plate');
    expect(() => setPlateToppings(d, 5, [])).toThrow('Invalid plate');
  });

  it('refuses changes to a submitted order', () => {
    const submitted = draft({
      plates: [plate([['Asada', 1]])],
      reference: '0007',
      submittedTicketId: 'ticket-1',
    });
    expect(() => add(submitted, 'Chorizo')).toThrow('already submitted');
    expect(() => togglePlateSide(submitted, 0, 'Grilled onions')).toThrow(
      'already submitted',
    );
    expect(() => addPlate(submitted)).toThrow('already submitted');
    expect(() => removeLine(submitted, 0, 0)).toThrow('already submitted');
    expect(editLine(submitted, 0, 0)).toEqual(submitted);
  });
});

describe('printing a draft', () => {
  it('includes the pending line, drops plates with no tacos and leaves the saved draft alone', () => {
    let d = add(newDraft(), 'Asada', 2);
    d = togglePlateSide(addPlate(d), 1, 'Grilled onions');
    const pending = pick(d, 'Chorizo', 3);
    const prepared = prepareDraftForPrint(pending);
    expect(prepared.plates).toEqual([
      plate([['Asada', 2]]),
      plate([['Chorizo', 3]], ['Grilled onions']),
    ]);
    expect(prepared.activePlate).toBe(0);
    expect(pending.editor).toEqual({ protein: 'Chorizo', quantity: 3 });
    const empty = togglePlateSide(
      addPlate(add(newDraft(), 'Asada')),
      1,
      'Grilled peppers',
    );
    expect(prepareDraftForPrint(empty).plates).toEqual([plate([['Asada', 1]])]);
    expect(() => prepareDraftForPrint(newDraft())).toThrow('Choose a protein');
  });

  it('commits an edit once rather than duplicating it', () => {
    const d = parseDraft({
      ...editLine(add(newDraft(), 'Asada', 2), 0, 0),
      editor: { protein: 'Asada', quantity: 5 },
    });
    expect(prepareDraftForPrint(d).plates).toEqual([plate([['Asada', 5]])]);
  });

  it('produces tickets with the customer name or the order number', () => {
    const d = prepareDraftForPrint(pick(newDraft(), 'Adobada', 2));
    const blank = draftTicket(d, 'id-1', time, '0043');
    expect(blank.customerName).toBeUndefined();
    expect(blank.displayName).toBe('Order #0043');
    expect(blank.plates).toEqual([plate([['Adobada', 2]])]);
    const named = draftTicket(
      parseDraft({ ...d, name: '  Pat ' }),
      'id-2',
      time,
      '0044',
    );
    expect(named.displayName).toBe('Pat');
    expect(() => draftTicket(pick(d, 'Asada'), 'id', time, '0001')).toThrow(
      'Add or cancel the taco line',
    );
  });

  it('allows incomplete editors and empty plates in drafts but rejects malformed drafts', () => {
    expect(
      parseDraft({ ...newDraft(), editor: { protein: '', quantity: 3 } })
        .editor,
    ).toEqual({ protein: '', quantity: 3 });
    for (const bad of [
      null,
      { ...newDraft(), plates: [] },
      { ...newDraft(), plates: Array(maxPlates + 1).fill(plate([])) },
      { ...newDraft(), activePlate: 1 },
      { ...newDraft(), activePlate: -1 },
      { ...newDraft(), editing: { plate: 0, line: 0 } },
      { ...newDraft(), editor: { protein: 'Asada', quantity: 0 } },
      {
        ...newDraft(),
        plates: [{ lines: [{ protein: '', quantity: 1 }], sides: [] }],
      },
      { ...newDraft(), submittedTicketId: 'ticket' },
      { ...newDraft(), name: 'A'.repeat(81) },
    ])
      expect(() => parseDraft(bad)).toThrow();
  });
});

describe('menu order and new choices', () => {
  const menu = menuOf({
    protein: ['Chorizo', 'Asada', 'Chicken'],
    side: ['Grilled peppers', 'Grilled onions'],
  });

  it('orders each plate’s lines and sides by the current menu, retired names last', () => {
    const d = draft({
      plates: [
        plate(
          [
            ['Al Pastor', 1],
            ['Asada', 2],
            ['Chorizo', 1],
          ],
          ['Grilled onions', 'Grilled peppers'],
        ),
        plate([['Chicken', 1]]),
      ],
    });
    const ordered = orderByMenu(d, menu);
    expect(ordered.plates[0].lines.map((l) => l.protein)).toEqual([
      'Chorizo',
      'Asada',
      'Al Pastor',
    ]);
    expect(ordered.plates[0].sides).toEqual([
      'Grilled peppers',
      'Grilled onions',
    ]);
    // Plate order is as entered.
    expect(ordered.plates[1].lines[0].protein).toBe('Chicken');
    const editing = editLine(d, 0, 0);
    expect(orderByMenu(editing, menu).plates[0].lines).toEqual(
      d.plates[0].lines,
    );
  });

  it('lists only menu names a draft newly uses, across plates and the editor', () => {
    const before = draft({
      plates: [plate([['Asada', 1]], ['Grilled onions'])],
    });
    const after = pick(
      draft({
        plates: [
          plate([['Asada', 2]], ['Grilled onions', 'Grilled peppers']),
          plate([['Chicken', 1]]),
        ],
      }),
      'Chorizo',
    );
    const added = newChoices(before, after);
    expect(added).toHaveLength(3);
    expect(added).toEqual(
      expect.arrayContaining([
        { category: 'protein', name: 'Chicken' },
        { category: 'side', name: 'Grilled peppers' },
        { category: 'protein', name: 'Chorizo' },
      ]),
    );
    expect(newChoices(after, before)).toEqual([]);
  });
});
